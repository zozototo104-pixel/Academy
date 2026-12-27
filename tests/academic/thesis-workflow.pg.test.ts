import { readyFixture } from '../ai/auto-ready-fixture'
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { Prisma, PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { PDFDocument } from 'pdf-lib'
import { keyHashForRateLimit } from '@/lib/secret-crypto'

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || !new URL(url).pathname.startsWith('/academy_audit'))) {
  throw new Error('Expected an isolated local academy_audit database')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
const pgTest = url ? test : test.skip
const prefix = 'workflow-' + crypto.randomUUID()
const student = { id: prefix + '-student', role: 'STUDENT', name: 'طالب' }
const supervisor = { id: prefix + '-supervisor', role: 'SUPERVISOR', name: 'مشرف' }
const outsider = { id: prefix + '-other', role: 'SUPERVISOR', name: 'مشرف آخر' }
const admin = { id: prefix + '-admin', name: 'الإدارة', role: 'ADMIN' }
let actor = student
const deadlineGateIds = new Set<string>()
let summarize = async () => 'ملخص النص'
const summaryInputs: string[] = []
const fileBuffers = new Map<string, Buffer>()
let nativeOverride: ((pages: readonly number[]) => { page: number; text: string; textProvenance: 'NATIVE_TEXT' }[]) | null = null
let ocrOverride: ((pages: readonly number[]) => { page: number; text: string; textProvenance: 'VISION_OCR' }[]) | null = null
let injectThesisTransaction: ((timing: 'before' | 'after') => void) | undefined
let injectThesisRelease: (() => void) | undefined
let isolateScheduledThesisId: string | undefined
let keyCounterFault: ((operation: 'upsert' | 'findUnique', window: string) => number | undefined) | undefined
let injectPaidReservation: ((timing: 'beforeWrite' | 'afterCommit') => void) | undefined
let injectSetting: ((operation: 'findMany' | 'upsert' | 'updateMany' | 'executeRaw', keys: string[]) => void) | undefined
const workerDb = new Proxy(db, {
  get(target, key) {
    if (key === '$transaction' && injectPaidReservation) return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      let reservation = false
      const result = await target.$transaction(tx => work(new Proxy(tx, {
        get(transaction, operation) {
          if (operation === '$executeRaw') return (sql: TemplateStringsArray, ...values: unknown[]) => {
            if (String(values[0]).startsWith('AI_PAID_SPEND:')) {
              reservation = true
              injectPaidReservation?.('beforeWrite')
            }
            return transaction.$executeRaw(sql, ...values)
          }
          const value = Reflect.get(transaction, operation, transaction)
          return typeof value === 'function' ? value.bind(transaction) : value
        },
      })))
      if (reservation) injectPaidReservation?.('afterCommit')
      return result
    }
    if (key === '$transaction' && injectThesisTransaction) return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const inject = injectThesisTransaction
      inject?.('before')
      const result = await target.$transaction(work)
      inject?.('after')
      return result
    }
    if (key === 'keyRateWindow' && keyCounterFault) return new Proxy(target.keyRateWindow, {
      get(model, operation) {
        if (operation === 'upsert') return async (args: Prisma.KeyRateWindowUpsertArgs) => {
          keyCounterFault?.(operation, args.where.keyHash_window_windowStart!.window)
          return model.upsert(args)
        }
        if (operation === 'findUnique') return async (args: Prisma.KeyRateWindowFindUniqueArgs) => {
          const fixtureCount = keyCounterFault?.(operation, args.where.keyHash_window_windowStart!.window)
          return fixtureCount === undefined ? model.findUnique(args) : { count: fixtureCount }
        }
        const value = Reflect.get(model, operation, model)
        return typeof value === 'function' ? value.bind(model) : value
      },
    })
    if (key === '$executeRaw' && injectSetting) return (sql: TemplateStringsArray, ...values: unknown[]) => {
      // An absent ranking row is written by the Setting CAS insert, not upsert.
      if (sql.join('').includes('INSERT INTO "Setting"') && typeof values[0] === 'string' && values[0].startsWith('AI_AUTO_RANKING:')) {
        injectSetting?.('executeRaw', [values[0]])
      }
      return target.$executeRaw(sql, ...values)
    }
    if (key === 'setting' && injectSetting) return new Proxy(target.setting, {
      get(model, operation) {
        if (operation === 'findMany') return (args: Prisma.SettingFindManyArgs) => {
          const filter = args.where?.key
          const keys = typeof filter === 'string' ? [filter]
            : Array.isArray(filter?.in) ? filter.in.map(String)
            : typeof filter?.startsWith === 'string' ? [filter.startsWith] : []
          injectSetting?.('findMany', keys)
          return model.findMany(args)
        }
        if (operation === 'upsert') return (args: Prisma.SettingUpsertArgs) => {
          injectSetting?.('upsert', [String(args.where.key)])
          return model.upsert(args)
        }
        if (operation === 'updateMany') return (args: Prisma.SettingUpdateManyArgs) => {
          const key = args.where?.key
          injectSetting?.('updateMany', typeof key === 'string' ? [key] : [])
          return model.updateMany(args)
        }
        const value = Reflect.get(model, operation, model)
        return typeof value === 'function' ? value.bind(model) : value
      },
    })
    if (key === 'thesisSubmission' && (injectThesisRelease || isolateScheduledThesisId)) return new Proxy(target.thesisSubmission, {
      get(model, operation) {
        const value = Reflect.get(model, operation, model)
        if (operation === 'updateMany') return (args: Prisma.ThesisSubmissionUpdateManyArgs) => {
          if (args.data.extractionLockToken === null) injectThesisRelease?.()
          return model.updateMany(args)
        }
        if (operation === 'findMany' && isolateScheduledThesisId) return (args: Prisma.ThesisSubmissionFindManyArgs) =>
          model.findMany({ ...args, where: { ...args.where, id: isolateScheduledThesisId } })
        return typeof value === 'function' ? value.bind(model) : value
      },
    })
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
mock.module('@/lib/db', () => ({ db: workerDb }))
// Route-handler integration has no Next.js request-local cookie context.
// The full journey uses real persisted session tokens and the actual auth
// resolver; only the transport of cookies between requests is simulated.
let realAuthJourney = false
const journeyCookies = new Map<string, string>()
const nextHeadersExports = { ...await import('next/headers') }
mock.module('next/headers', () => ({
  ...nextHeadersExports,
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => name === 'aact_session' && journeyCookies.has(actor.id) ? { name, value: journeyCookies.get(actor.id)! } : undefined,
    set: (name: string, value: string) => { if (name === 'aact_session') journeyCookies.set(actor.id, value) },
    delete: (name: string) => { if (name === 'aact_session') journeyCookies.delete(actor.id) },
  }),
}))
const authExports = { ...await import('@/lib/auth') }
mock.module('@/lib/auth', () => ({ ...authExports,
  getCurrentUser: async () => realAuthJourney ? authExports.getCurrentUser() : actor,
  requireUser: async () => realAuthJourney ? authExports.requireUser() : actor,
  requireAdmin: async () => {
    if (realAuthJourney) return authExports.requireAdmin()
    if (actor !== admin) throw new Error('UNAUTHORIZED')
    return admin
  },
}))
let scientificUnavailable = false
let privateQuestionUnavailable = false
const reportInputs: string[] = []
const privateInputs: string[] = []
const synthesisInputs: string[] = []
let legacyDefenseEvaluation: (() => Promise<string>) | null = null
const privateMarker = 'PRIVATE_EXPECTED_DISCUSSION_' + prefix
function fixtureScientificOutput(index: number, quote: string) {
  const finding = { assessment: 'ملاحظة علمية تستند إلى النص المستخرج', evidence: [{ chunkIndex: index, quote, pageStart: 999 }] }
  return {
    executiveSummary: finding, methodologySuitability: { ...finding, evidence: [{ chunkIndex: index, quote: 'اقتباس مختلق غير موجود في المصدر' }] },
    literatureEvaluation: finding, resultsAlignment: finding, titleConsistency: finding, citationQuality: finding,
    strengths: [finding], weaknesses: [finding], readiness: { ...finding, level: 'READY_FOR_HUMAN_REVIEW' },
  }
}
const text_aiExports = { ...await import('@/lib/text-ai') }
let runRealSettingsFailure = false
mock.module('@/lib/text-ai', () => ({ ...text_aiExports, textAiComplete: (input: Parameters<typeof text_aiExports.textAiComplete>[0]) => {
  if (runRealSettingsFailure) return text_aiExports.textAiComplete(input)
  summaryInputs.push(input.history.map(item => item.text).join('\n')); return summarize()
}, textAiCompleteJson: async (input: Parameters<typeof text_aiExports.textAiCompleteJson>[0]) => {
  if (runRealSettingsFailure) return text_aiExports.textAiCompleteJson(input)
  const text = input.history.map(item => item.text).join('\n')
  if (legacyDefenseEvaluation && text.includes('<<<STUDENT_ANSWER>>>')) return legacyDefenseEvaluation()
  const match = text.match(/# (\d+)\n([^\n]+)/)
  const index = Number(match?.[1] ?? 0), quote = (match?.[2] || 'نص الاختبار').trim().slice(0, 60)
  if (text.startsWith('SCIENTIFIC_SOURCE_GROUP')) {
    reportInputs.push(text)
    if (scientificUnavailable) throw new Error('private provider diagnostic')
    return JSON.stringify(fixtureScientificOutput(index, quote))
  }
  if (text.startsWith('PRIVATE_QUESTION_GROUP')) {
    privateInputs.push(text)
    if (privateQuestionUnavailable) throw new Error('private provider diagnostic')
    const question = { question: 'كيف تبرر اختيار المنهجية العلمية للبحث؟', focus: 'المنهجية',
      expectedDiscussion: privateMarker, evidence: [{ chunkIndex: index, quote }] }
    return JSON.stringify({ questions: [question, { ...question, question: 'سؤال يستند إلى اقتباس غير موجود', evidence: [{ chunkIndex: index, quote: 'اقتباس مختلق غير موجود في المصدر' }] }] })
  }
  synthesisInputs.push(text)
  return JSON.stringify({ problem: 'إشكالية النسخة', keyFindings: ['نتيجة'] })
} }))
let titleAssistReply: () => Promise<string> = async () => JSON.stringify({ topics: [] })
const titleAssistInputs: string[] = []
const geminiExports = { ...await import('@/lib/gemini') }
mock.module('@/lib/gemini', () => ({ ...geminiExports, geminiCompleteJson: async (opts: Parameters<typeof geminiExports.geminiCompleteJson>[0]) => {
  if (opts.taskType !== 'THESIS_TOPICS') throw new Error('Unexpected Gemini task in title assistance test')
  titleAssistInputs.push(opts.history.map(turn => turn.text).join('\n'))
  return titleAssistReply()
} }))
const bookReaderExports = { ...await import('@/lib/book-reader') }
mock.module('@/lib/book-reader', () => ({ ...bookReaderExports,
  extractNumberedPdfPages: async (buffer: Buffer, pages: readonly number[], strict?: boolean) => nativeOverride ? nativeOverride(pages) : bookReaderExports.extractNumberedPdfPages(buffer, pages, strict),
  transcribeScannedDocumentWithVision: async (...args: Parameters<typeof bookReaderExports.transcribeScannedDocumentWithVision>) =>
    ocrOverride ? ocrOverride(args[1]) : bookReaderExports.transcribeScannedDocumentWithVision(...args),
}))
const notifyExports = { ...await import('@/lib/notify') }
mock.module('@/lib/notify', () => ({ ...notifyExports,
  audit: async (...args: Parameters<typeof notifyExports.audit>) => { if (realAuthJourney) await notifyExports.audit(...args) },
  notify: async (...args: Parameters<typeof notifyExports.notify>) => { if (realAuthJourney) await notifyExports.notify(...args) },
  notifyAdmins: async (...args: Parameters<typeof notifyExports.notifyAdmins>) => { if (realAuthJourney) await notifyExports.notifyAdmins(...args) },
}))
const mailerExports = { ...await import('@/lib/mailer') }
let verificationLink = ''
// No network mail or real mailbox is needed in the isolated journey.
// Capture only the verification link generated by the real registration API.
mock.module('@/lib/mailer', () => ({ ...mailerExports,
  ...Object.fromEntries(Object.entries(mailerExports).filter(([key, value]) => /^email[A-Z]/.test(key) && typeof value === 'function').map(([key]) => [key, async () => true])),
  emailVerifyAccount: async (_to: string, _name: string, link: string) => { verificationLink = link; return true },
  emailDefenseScheduled: async () => {}, emailThesisFinalRevision: async () => {},
  emailThesisResultApproved: async () => {}, emailThesisPlanDecision: async () => {}, emailThesisTopicDecision: async () => {},
}))
const enrollment_completionExports = { ...await import('@/lib/enrollment-completion') }
// The continuous student journey exercises the real graduation transaction.
// Other narrowly scoped research fixtures must not create graduation records.
let realGraduationScope = ''
const realGraduationIds = new Set<string>()
mock.module('@/lib/enrollment-completion', () => ({ ...enrollment_completionExports,
  registerGraduationRequest: async (input: Parameters<typeof enrollment_completionExports.registerGraduationRequest>[0]) =>
    (realGraduationScope && (input.enrollmentId === realGraduationScope || input.admissionId === realGraduationScope)) ||
      [input.enrollmentId, input.admissionId, input.programId].some(id => !!id && realGraduationIds.has(id))
      ? enrollment_completionExports.registerGraduationRequest(input) : { registered: false },
}))
const storageExports = { ...await import('@/lib/storage') }
const defenseArchiveFiles = new Map<string, { buffer: Buffer; mimeType: string }>()
mock.module('@/lib/storage', () => ({ ...storageExports, storeFileBuffer: async (input: Parameters<typeof storageExports.storeFileBuffer>[0]) => {
  if (input.namespace.startsWith('defense-recordings/session/')) {
    const key = input.namespace + '/' + crypto.randomUUID() + '-' + input.fileName
    await input.beforeWrite?.(key)
    const mimeType = input.mimeType || 'video/webm'
    defenseArchiveFiles.set(key, { buffer: input.buffer, mimeType })
    return { key, provider: 'local', url: '/api/files/' + key, size: input.buffer.length, mimeType }
  }
  return { key: input.fileName.startsWith('draft-fixture-') ? 'thesis/' + prefix + '-' + input.fileName : 'thesis/' + prefix + '-new', provider: 'local', size: 10 }
},
  readStoredFile: async (input: Parameters<typeof storageExports.readStoredFile>[0]) => input.key && defenseArchiveFiles.has(input.key) ? defenseArchiveFiles.get(input.key)! : storageExports.readStoredFile(input),
  getStorageDownloadPathForKey: (key: string) => '/api/files/' + key, deleteStoredFile: async (key: string) => { defenseArchiveFiles.delete(key); return true },
  getFileBufferFromStorageOrBase64: async (input: Parameters<typeof storageExports.getFileBufferFromStorageOrBase64>[0]) => {
    const buffer = input.key ? fileBuffers.get(input.key) : undefined
    return buffer ? { buffer, mimeType: 'application/pdf' } : storageExports.getFileBufferFromStorageOrBase64(input)
  },
}))

const progressionExports = { ...await import('@/lib/progression') }
mock.module('@/lib/progression', () => ({ ...progressionExports, thesisGate: async (...args: Parameters<typeof progressionExports.thesisGate>) => {
  if (deadlineGateIds.has(args[1].id)) return { required: true, open: true, reasons: [], cumulative: 40 }
  return progressionExports.thesisGate(...args)
} }))
const { processThesisStep, groupThesisSummaries, pendingExtraction } = await import('@/lib/thesis-processor')
const { POST: review } = await import('@/app/api/supervisor/thesis-decision/route')
const { PATCH: decide, GET: listTheses } = await import('@/app/api/admin/thesis/route')
const { GET: defenseSessions, POST: configureDefenseCommittee } = await import('@/app/api/defense/sessions/route')
const { POST: defenseLifecycle } = await import('@/app/api/defense/lifecycle/route')
const { POST: upload } = await import('@/app/api/thesis/upload-chunk/route')
const { thesisScores } = await import('@/lib/final-grade')
const { captureEnrollmentSnapshot } = await import('@/lib/rules-snapshot')
const { canAccessStorageKeyWithClient } = await import('@/lib/file-access-policy')
const { reconcileThesisEligibilityForEnrollment } = await import('@/lib/thesis-eligibility-notices')
const { POST: requestExtension } = await import('@/app/api/thesis/extensions/route')
const { PATCH: decideExtension, GET: listExtensions } = await import('@/app/api/admin/thesis/extensions/route')
const { GET: studentThesis, POST: submitThesis } = await import('@/app/api/thesis/route')
const { readThesisDeadline, extendedThesisDeadline } = await import('@/lib/thesis-deadline')

function request(body: object) {
  return new NextRequest('https://academy.test/api/test', { method: 'POST', body: JSON.stringify(body) })
}
beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [student, supervisor, outsider, admin].map(u => ({ ...u, email: u.id + '@example.test', password: 'fixture' })) })
  await db.program.create({ data: { id: prefix, slug: prefix, titleAr: 'برنامج', category: 'MASTERS', description: 'اختبار' } })
  await db.admissionApplication.create({ data: { id: prefix, reference: prefix, userId: student.id, supervisorId: supervisor.id,
    programId: prefix, program: 'برنامج', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test' } })
})
async function fixture(suffix: string) {
  return db.thesisSubmission.create({ data: { id: prefix + suffix, admissionId: prefix, userId: student.id,
    title: 'عنوان', abstract: 'ملخص', status: 'SUBMITTED', fileStorageKey: 'thesis/' + prefix + suffix,
    fileVersion: 1, fileName: 'research.pdf', extractionStatus: 'ANALYZING', extractionTotalPages: 1, extractionPagesDone: 1,
    extractionCoverage: { fileVersion: 1, cursor: 1, failures: [], blankPages: [], synthesis: [] },
    chunks: { create: { index: 0, text: 'نص الاختبار' } } } })
}
afterAll(async () => {
  if (url) {
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: prefix } } })
    await db.thesisSubmission.deleteMany({ where: { userId: student.id } })
    await db.enrollment.deleteMany({ where: { id: { in: [prefix + '-eligibility', prefix + '-manual-schedule-enrollment', prefix + '-legacy-minutes-enrollment', prefix + '-agency-enrollment'] } } })
    await db.admissionApplication.deleteMany({ where: { id: prefix } })
    await db.program.deleteMany({ where: { id: prefix } })
    await db.auditLog.deleteMany({ where: { actorId: admin.id } })
    await db.user.deleteMany({ where: { id: { in: [student.id, supervisor.id, outsider.id, admin.id] } } })
  }
  await db.$disconnect()
})

pgTest('grade appeal claims and in-app notices roll back together and are unique on concurrent submission', async () => {
  const { POST: fileUnitAppeal } = await import('@/app/api/unit-exam/appeal/route')
  const { POST: fileProgramAppeal } = await import('@/app/api/program-exam/appeal/route')
  const id = prefix + '-atomic-appeal'
  const marker = 'grade-appeal-atomicity-fixture:' + id
  const startUnit = { userId: student.id, status: 'GRADED', score: 72, passed: true, appealStatus: null }
  const startProgram = { ...startUnit, appealStatus: 'NONE' }
  const whereNotices = { body: { contains: marker } }
  const previousActor = actor
  try {
    actor = student
    await db.program.create({ data: { id, slug: id, titleAr: 'برنامج اختبار الالتماس', category: 'MASTERS', description: 'اختبار معزول' } })
    await db.enrollment.create({ data: { id, userId: student.id, programId: id, status: 'ACTIVE' } })
    await db.admissionApplication.create({ data: { id, reference: id, userId: student.id, supervisorId: supervisor.id,
      programId: id, program: 'برنامج اختبار الالتماس', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test' } })
    const unit = await db.unit.create({ data: { programId: id, semester: 1, order: 1, title: 'وحدة تجريبية', content: '[]' } })
    const unitExam = await db.exam.create({ data: { unitId: unit.id, title: marker + ':unit', status: 'READY' } })
    const programExam = await db.programExam.create({ data: { programId: id, semester: 1, title: marker + ':program', status: 'READY' } })
    await db.examAttempt.create({ data: { id, examId: unitExam.id, ...startUnit } })
    await db.programExamAttempt.create({ data: { id, examId: programExam.id, ...startProgram } })

    // Restrict only the synthetic supervisor's notices. The provisioned PG
    // rejects that recipient, while the administration row itself is valid.
    await db.$executeRaw`ALTER TABLE "Notification" ADD CONSTRAINT "test_grade_appeal_notice_failure"
      CHECK (NOT ("userId" LIKE 'workflow-%-supervisor' AND "body" LIKE '%grade-appeal-atomicity-fixture:%')) NOT VALID`
    try {
      const failure = () => request({ attemptId: id, reason: 'trigger the synthetic write failure' })
      expect((await fileUnitAppeal(failure())).status).toBe(500)
      expect((await fileProgramAppeal(failure())).status).toBe(500)
      expect(await db.examAttempt.findUnique({ where: { id } })).toMatchObject({ ...startUnit, appealReason: null, appealedAt: null })
      expect(await db.programExamAttempt.findUnique({ where: { id } })).toMatchObject({ ...startProgram, appealReason: null, appealedAt: null })
      expect(await db.notification.count({ where: whereNotices })).toBe(0)
    } finally {
      await db.$executeRaw`ALTER TABLE "Notification" DROP CONSTRAINT "test_grade_appeal_notice_failure"`
    }

    const reason = 'أرجو مراجعة الإجابة المصححة'
    for (const submit of [fileUnitAppeal, fileProgramAppeal]) {
      const post = (text: string) => submit(request({ attemptId: id, reason: text }))
      const reasons = [reason + ' ١', reason + ' ٢']
      const submitted = await Promise.all(reasons.map(post))
      expect(submitted.map(result => result.status).sort()).toEqual([200, 409])
      const persisted = submit === fileUnitAppeal ? await db.examAttempt.findUnique({ where: { id } }) : await db.programExamAttempt.findUnique({ where: { id } })
      expect(persisted).toMatchObject({ score: 72, passed: true, appealStatus: 'PENDING', appealReason: reasons[submitted.findIndex(result => result.status === 200)] })
      expect(persisted?.appealedAt).toBeInstanceOf(Date)
    }
    // The suite may run alongside another synthetic data seed; only these
    // fixture users are needed to prove the existing recipients and links.
    const notices = await db.notification.findMany({ where: { ...whereNotices, userId: { in: [admin.id, supervisor.id, outsider.id, student.id] } }, select: { userId: true, link: true, title: true, type: true } })
    expect(notices).toHaveLength(4)
    expect(notices).toEqual(expect.arrayContaining([
      { userId: admin.id, link: 'admin', title: 'التماس مراجعة على امتحان وحدة', type: 'GENERAL' },
      { userId: supervisor.id, link: '/?view=supervisor', title: 'التماس مراجعة جديد من طالبك', type: 'GENERAL' },
      { userId: admin.id, link: 'admin', title: 'اعتراض جديد على نتيجة امتحان', type: 'GENERAL' },
      { userId: supervisor.id, link: 'admin', title: 'اعتراض جديد على نتيجة امتحان', type: 'GENERAL' },
    ]))
  } finally {
    actor = previousActor
    await db.notification.deleteMany({ where: whereNotices })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    // Fixture teardown only: the real exam deletion guard remains restrictive.
    await db.examAttempt.deleteMany({ where: { id, userId: student.id, exam: { unit: { programId: id } } } })
    await db.program.deleteMany({ where: { id } })
  }
})

pgTest('report, scoped review, external scheduling and committee marks work without an AI examiner', async () => {
  const thesis = await fixture('-manual')
  const id = thesis.id
  await runToTerminal(id)
  const report = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  expect(report.extractionStatus).toBe('READY')
  expect(report.digest).toMatchObject({ problem: 'إشكالية النسخة' })
  expect(await db.notificationOutbox.count({ where: { recipientUserId: supervisor.id, kind: 'THESIS' } })).toBe(1)
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-report:' + id + ':1:admins', recipientRole: 'ADMINS' } })).toBe(1)
  const decision = { id, fileVersion: 1, action: 'READY' }
  actor = admin
  const schedule = { id, fileVersion: 1, action: 'SCHEDULE', defenseDate: new Date(Date.now() + 5 * 60_000).toISOString(), committee: '["عضو اللجنة"]', defenseMode: 'ZOOM' }
  expect((await decide(request(schedule))).status).toBe(409)
  actor = outsider
  expect((await review(request(decision))).status).toBe(409)
  actor = supervisor
  expect((await review(request({ ...decision, fileVersion: 2 }))).status).toBe(409)
  expect((await review(request(decision))).status).toBe(200)
  actor = admin
  expect((await decide(request(schedule))).status).toBe(400)
  const result = { id, action: 'RESULT', fileVersion: 1, passed: true, resultScore: 92, writtenScore: 74, defenseMinutes: 'ناقشت اللجنة النتائج.', defenseAttendance: 'اللجنة والطالب' }
  expect((await decide(request(result))).status).toBe(409)
  await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'THESIS' } })
  const scheduledEnrollment = await db.enrollment.create({ data: { id: prefix + '-manual-schedule-enrollment', userId: student.id, programId: prefix, status: 'ACTIVE' } })
  expect((await decide(request({ ...schedule, defenseMeetingUrl: 'https://zoom.us.attacker.test/j/12345678901' }))).status).toBe(400)
  const beforeInvalidZoom = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  const noticeCountBeforeInvalidZoom = await db.notificationOutbox.count()
  for (const invalidZoomUrl of ['https://zoom.us/pricing', 'https://zoom.us/signup', 'https://zoom.us/j/123', 'https://zoom.us/start/videomeeting', 'https://zoom.us/j/12345678901/extra']) {
    expect((await decide(request({ ...schedule, defenseMeetingUrl: invalidZoomUrl }))).status).toBe(400)
  }
  expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(beforeInvalidZoom)
  expect(await db.defenseSession.count({ where: { thesisId: id } })).toBe(0)
  expect(await db.notificationOutbox.count()).toBe(noticeCountBeforeInvalidZoom)
  const fixtureZoomUrl = 'https://us02web.zoom.us/j/12345678901?pwd=fixture'
  const fixtureZoomPasscode = 'fixture-zoom-code'
  expect((await decide(request({ ...schedule, defenseMeetingUrl: fixtureZoomUrl, zoomPasscode: fixtureZoomPasscode }))).status).toBe(200)
  const session = await db.defenseSession.findFirstOrThrow({ where: { thesisId: id } })
  expect(session).toMatchObject({ thesisId: id, admissionId: prefix, attempt: 1, fileVersion: 1, mode: 'ZOOM', state: 'SCHEDULED', committeeRevision: 0 })
  expect(session.zoomPasscode).toBe(fixtureZoomPasscode)
  const { POST: joinZoom } = await import('@/app/api/defense/zoom/route')
  const zoomAccess = () => joinZoom(request({ sessionId: session.id }))
  actor = student
  expect((await zoomAccess()).status).toBe(409) // committee not configured
  actor = admin
  const initialKey = 'defense-initial-schedule:' + session.id + ':' + student.id
  const initialNotice = await db.notificationOutbox.findUniqueOrThrow({ where: { idempotencyKey: initialKey } })
  expect(initialNotice.recipientUserId).toBe(student.id)
  expect(initialNotice.body).toContain(session.scheduledAt.toISOString())
  expect(initialNotice.body).not.toContain('https://zoom.us')
  expect((await decide(request({ ...schedule, defenseMeetingUrl: fixtureZoomUrl }))).status).toBe(409)
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: initialKey } })).toBe(1)
  expect(await db.defenseCommitteeMember.count({ where: { sessionId: session.id } })).toBe(0)
  const committeeAction = (fields: object = {}) => configureDefenseCommittee(request({ sessionId: session.id, committeeRevision: 0,
    memberIds: [outsider.id], chairUserId: outsider.id, quorum: 1, reason: 'تعيين اللجنة بالهوية الفعلية', ...fields }))
  const questions = () => defenseSessions(new NextRequest('https://academy.test/api/defense/sessions?sessionId=' + session.id))
  await db.thesisPreparationQuestion.createMany({ data: [
    { thesisId: id, fileVersion: 1, generation: 'MANUAL', sourceKey: 'approved-human', origin: 'HUMAN', question: 'سؤال معتمد للجنة فقط', focus: 'منهجية', expectedDiscussion: 'PRIVATE_APPROVED_DEFENSE_QUESTION', status: 'APPROVED' },
    { thesisId: id, fileVersion: 1, generation: 'MANUAL', sourceKey: 'draft', origin: 'HUMAN', question: 'PRIVATE_DRAFT_DEFENSE_QUESTION', focus: 'منهجية', status: 'DRAFT' },
    { thesisId: id, fileVersion: 1, generation: 'stale-generation', sourceKey: 'old-ai', origin: 'AI', question: 'PRIVATE_STALE_DEFENSE_QUESTION', focus: 'منهجية', status: 'APPROVED' },
  ] })
  actor = outsider
  expect((await questions()).status).toBe(404)
  expect((await committeeAction()).status).toBe(403)
  actor = admin
  expect((await committeeAction({ memberIds: [student.id], chairUserId: student.id })).status).toBe(409)
  expect((await committeeAction({ quorum: 2 })).status).toBe(400)
  expect((await committeeAction()).status).toBe(200)
  expect((await committeeAction()).status).toBe(409)
  actor = supervisor
  expect((await questions()).status).toBe(404)
  actor = student
  expect((await questions()).status).toBe(404)
  actor = outsider
  const questionResponse = await questions()
  expect(questionResponse.status).toBe(200)
  const questionData = await questionResponse.json()
  expect(questionData.questions).toHaveLength(1)
  expect(JSON.stringify(questionData)).toContain('PRIVATE_APPROVED_DEFENSE_QUESTION')
  expect(JSON.stringify(questionData)).not.toContain('PRIVATE_DRAFT_DEFENSE_QUESTION')
  expect(JSON.stringify(questionData)).not.toContain('PRIVATE_STALE_DEFENSE_QUESTION')
  actor = admin
  expect((await committeeAction({ committeeRevision: 1, memberIds: [supervisor.id], chairUserId: supervisor.id })).status).toBe(200)
  const committeeNotices = await db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: 'defense-committee:' + session.id + ':' } } })
  expect(committeeNotices).toHaveLength(3)
  expect(committeeNotices.filter(n => n.recipientUserId === outsider.id)).toHaveLength(2)
  expect(committeeNotices.filter(n => n.recipientUserId === supervisor.id)).toHaveLength(1)
  expect(JSON.stringify(committeeNotices)).not.toContain('PRIVATE_APPROVED_DEFENSE_QUESTION')
  expect(JSON.stringify(committeeNotices)).not.toContain('تعيين اللجنة بالهوية الفعلية')
  expect(JSON.stringify(committeeNotices)).not.toContain('https://zoom.us')
  expect(JSON.stringify(committeeNotices)).not.toContain(fixtureZoomPasscode)
  expect(initialNotice.body).not.toContain(fixtureZoomPasscode)
  const savedKey = process.env.ZOOM_MEETING_SDK_CLIENT_ID
  const savedSecret = process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
  process.env.ZOOM_MEETING_SDK_CLIENT_ID = 'fixture-sdk-key'
  process.env.ZOOM_MEETING_SDK_CLIENT_SECRET = 'fixture-sdk-secret-not-for-network'
  try {
    actor = outsider
    const rejected = await zoomAccess()
    expect(rejected.status).toBe(403)
    expect(await rejected.text()).not.toContain(fixtureZoomPasscode)
    const beforeJoin = await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })
    const beforeAttendance = await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })
    for (const permitted of [student, supervisor, admin]) {
      actor = permitted
      const response = await zoomAccess()
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('no-store')
      const body = await response.json()
      expect(body).toMatchObject({ meetingUrl: fixtureZoomUrl, meetingPasscode: fixtureZoomPasscode, zoomSdk: { meetingNumber: '12345678901', password: fixtureZoomPasscode, userName: permitted.name } })
      const payload = JSON.parse(Buffer.from(body.zoomSdk.signature.split('.')[1], 'base64url').toString())
      expect(payload).toMatchObject({ role: 0, mn: '12345678901', sdkKey: 'fixture-sdk-key' })
      expect(JSON.stringify(body)).not.toContain('fixture-sdk-secret-not-for-network')
    }
    expect(await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).toEqual(beforeJoin)
    expect(await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })).toBe(beforeAttendance)
    const future = new Date(Date.now() + 86400000)
    await db.defenseSession.update({ where: { id: session.id }, data: { scheduledAt: future } })
    await db.thesisSubmission.update({ where: { id }, data: { defenseDate: future } })
    actor = student
    try {
      const early = await zoomAccess()
      expect(early.status).toBe(409)
      expect(await early.text()).not.toContain(fixtureZoomPasscode)
    } finally {
      await db.defenseSession.update({ where: { id: session.id }, data: { scheduledAt: session.scheduledAt } })
      await db.thesisSubmission.update({ where: { id }, data: { defenseDate: session.scheduledAt } })
    }
  } finally {
    if (savedKey === undefined) delete process.env.ZOOM_MEETING_SDK_CLIENT_ID; else process.env.ZOOM_MEETING_SDK_CLIENT_ID = savedKey
    if (savedSecret === undefined) delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET; else process.env.ZOOM_MEETING_SDK_CLIENT_SECRET = savedSecret
    actor = admin
  }
  const reminder = { action: 'REMIND_COMMITTEE', sessionId: session.id, committeeRevision: 2, lifecycleRevision: 0, confirmed: true }
  expect((await configureDefenseCommittee(request({ ...reminder, committeeRevision: 1 }))).status).toBe(409)
  expect((await configureDefenseCommittee(request({ ...reminder, confirmed: false }))).status).toBe(400)
  expect(await (await configureDefenseCommittee(request(reminder))).json()).toMatchObject({ added: 1, duplicate: false })
  expect(await (await configureDefenseCommittee(request(reminder))).json()).toMatchObject({ added: 0, duplicate: true })
  const reminderNotices = await db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: 'defense-committee-reminder:' + session.id + ':' } } })
  expect(reminderNotices.map(n => n.recipientUserId)).toEqual([supervisor.id])
  const { queueDefenseCommitteeReminder, scanDefenseCommitteeReminders } = await import('@/lib/defense-reminders')
  expect(await queueDefenseCommitteeReminder(db, session.id)).toMatchObject({ added: 0, duplicate: true })
  await scanDefenseCommitteeReminders(db, new Date(), { limit: 100, budgetMs: 4000 })
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'defense-committee-reminder:' + session.id + ':' } } })).toBe(1)
  actor = outsider
  expect((await configureDefenseCommittee(request(reminder))).status).toBe(403)
  expect((await questions()).status).toBe(404)
  actor = supervisor
  expect((await questions()).status).toBe(200)
  actor = admin
  expect((await decide(request({ ...result, fileVersion: 0 }))).status).toBe(409)
  expect((await decide(request({ id, action: 'REQUEST_FINAL_REVISION', fileVersion: 1, reviewNote: 'ملاحظة متأخرة' }))).status).toBe(409)
  // Invalid marks must be rejected before any result, admission or outbox mutation.
  const gradeBefore = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  const admissionBefore = await db.admissionApplication.findUniqueOrThrow({ where: { id: gradeBefore.admissionId! } })
  const noticeCountBefore = await db.notificationOutbox.count()
  for (const invalid of [null, '', ' ', '0', '75', true, false, -1, 101]) {
    expect((await decide(request({ ...result, writtenScore: invalid }))).status).toBe(400)
    expect((await decide(request({ ...result, resultScore: invalid }))).status).toBe(400)
  }
  expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(gradeBefore)
  expect(await db.admissionApplication.findUniqueOrThrow({ where: { id: gradeBefore.admissionId! } })).toEqual(admissionBefore)
  expect(await db.notificationOutbox.count()).toBe(noticeCountBefore)
  expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
  const lifecycle = (fields: object = {}) => defenseLifecycle(request({ sessionId: session.id, action: 'START', committeeRevision: 2,
    lifecycleRevision: 0, memberIds: [supervisor.id], studentPresent: true, reason: 'وثقت اللجنة الحضور الفعلي', ...fields }))
  actor = student
  expect((await lifecycle()).status).toBe(403)
  const { POST: legacyDefenseAction } = await import('@/app/api/defense/route')
  const legacyStart = await legacyDefenseAction(request({ thesisId: id, action: 'start' }))
  expect(legacyStart.status).toBe(409)
  expect((await legacyStart.json()).code).toBe('MANAGED_DEFENSE')
  actor = outsider
  expect((await lifecycle()).status).toBe(403)
  actor = supervisor
  expect((await lifecycle({ memberIds: [outsider.id] })).status).toBe(409)
  expect((await lifecycle({ studentPresent: false })).status).toBe(400)
  expect((await lifecycle({ committeeRevision: 1 })).status).toBe(409)
  expect((await lifecycle()).status).toBe(200)
  expect((await lifecycle()).status).toBe(409)
  actor = student
  expect((await legacyDefenseAction(request({ thesisId: id, action: 'end' }))).status).toBe(409)
  actor = admin
  expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
  actor = supervisor
  const beforeHumanEnd = summaryInputs.length
  const priorSummarize = summarize
  summarize = async () => { throw Error('AI intentionally unavailable during human end') }
  try {
    expect((await lifecycle({ action: 'END', lifecycleRevision: 1, minutes: 'أتمت اللجنة البشرية المناقشة دون ذكاء اصطناعي.' })).status).toBe(200)
  } finally { summarize = priorSummarize }
  expect(summaryInputs.length).toBe(beforeHumanEnd)
  expect(await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })).toBe(2)
  const evaluationNotices = await db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: 'defense-evaluation-ready:' + session.id + ':' } } })
  expect(evaluationNotices.map(n => n.recipientUserId)).toEqual([supervisor.id])
  const endNotice = await db.notificationOutbox.findFirstOrThrow({ where: { idempotencyKey: { startsWith: 'defense-human-ended:' + session.id + ':' } } })
  expect(endNotice.recipientUserId).toBe(student.id)
  expect(endNotice.body).not.toContain('أتمت اللجنة البشرية')
  expect((await lifecycle({ action: 'END', lifecycleRevision: 1, minutes: 'إعادة إرسال إنهاء المحاولة نفسها' })).status).toBe(409)
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'defense-evaluation-ready:' + session.id + ':' } } })).toBe(1)
  const { POST: evaluate, GET: readEvaluation } = await import('@/app/api/defense/evaluations/route')
  const assessment = { sessionId:session.id, action:'SUBMIT', requestId:prefix+'-rubric', committeeRevision:2, lifecycleRevision:2,
    note:'تقييم بشري مستقل لجميع المعايير', confirmed:true, criteria:{ methodology:9.2,results:9.2,contribution:9.2,literature:9.2,presentation:9.2 } }
  const approval = { ...assessment, action:'APPROVE', requestId:prefix+'-aggregate', expectedScore:92 }
  const read = () => readEvaluation(new NextRequest('https://academy.test/api/defense/evaluations?sessionId='+session.id))
  actor = student
  expect((await read()).status).toBe(404)
  expect((await evaluate(request(assessment))).status).toBe(404)
  actor = outsider
  expect((await evaluate(request(assessment))).status).toBe(404)
  actor = admin
  expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
  expect((await evaluate(request(approval))).status).toBe(409)
  actor = supervisor
  expect((await evaluate(request({ ...assessment,criteria:{ methodology:10 } }))).status).toBe(400)
  expect((await evaluate(request({ ...assessment,lifecycleRevision:1 }))).status).toBe(409)
  expect((await evaluate(request(approval))).status).toBe(403)
  expect((await evaluate(request(assessment))).status).toBe(200)
  expect((await (await evaluate(request(assessment))).json()).duplicate).toBe(true)
  expect((await evaluate(request({ ...assessment,note:'تغيير تقييم محفوظ ممنوع' }))).status).toBe(409)
  expect((await (await read()).json()).own.score).toBe(92)
  actor = admin
  expect((await evaluate(request({ ...approval,expectedScore:91 }))).status).toBe(409)
  expect((await evaluate(request(approval))).status).toBe(200)
  expect((await (await evaluate(request(approval))).json()).duplicate).toBe(true)
  expect((await decide(request({ ...result,sessionId:session.id,resultScore:100 }))).status).toBe(409)
  expect((await decide(request(result))).status).toBe(409)
  await db.defenseSession.update({ where: { id: session.id }, data: { reportGeneration: 'stale-verified-report' } })
  expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
  expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).status).toBe('SCHEDULED')
  await db.defenseSession.update({ where: { id: session.id }, data: { reportGeneration: session.reportGeneration } })
  // Even a valid human approval cannot overwrite a completed historic award.
  await db.enrollment.delete({ where: { id: scheduledEnrollment.id } })
  expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
  const enrollment = await db.enrollment.create({ data: { id: prefix + '-manual-result-enrollment', userId: student.id, programId: prefix, status: 'COMPLETED', finalScore: 83, certificateNo: prefix + '-historical' } })
  try {
    const certificate = await db.certificate.create({ data: { serial: prefix + '-historical', qrToken: prefix + '-historical-qr',
      type: 'PROGRAM_COMPLETION', holderName: student.name, program: 'برنامج', grade: '83%', userId: student.id,
      admissionId: prefix, enrollmentId: enrollment.id, legacy: true } })
    try {
      expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
      expect(await db.enrollment.findUniqueOrThrow({ where: { id: enrollment.id } })).toEqual(enrollment)
      expect(await db.certificate.findUniqueOrThrow({ where: { id: certificate.id } })).toEqual(certificate)
      expect(await db.defenseOutcomeDecision.count({ where: { sessionId: session.id } })).toBe(0)
      // Even an erroneously reactivated enrollment cannot bypass an issued award.
      await db.enrollment.update({ where: { id: enrollment.id }, data: { status: 'ACTIVE', finalScore: null, certificateNo: null } })
      expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(409)
      expect(await db.certificate.findUniqueOrThrow({ where: { id: certificate.id } })).toEqual(certificate)
    } finally { await db.certificate.delete({ where: { id: certificate.id } }) } // isolated synthetic data only
    expect((await decide(request({ ...result, sessionId: session.id }))).status).toBe(200)
  } finally { await db.enrollment.delete({ where: { id: enrollment.id } }) }
  expect((await decide(request(result))).status).toBe(409)
  const final = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  const resultNotice = await db.notificationOutbox.findUniqueOrThrow({ where: { idempotencyKey: 'defense-final-result:' + session.id + ':' + student.id } })
  expect(resultNotice.recipientUserId).toBe(student.id)
  expect(resultNotice.body).not.toContain('92')
  expect(resultNotice.body).not.toContain('74')
  expect(resultNotice.body).not.toContain('ناقشت اللجنة')
  expect(await queueDefenseCommitteeReminder(db, session.id)).toMatchObject({ added: 0, duplicate: false })
  expect(final).toMatchObject({ defenseStatus: 'COMPLETED', status: 'RESULT_APPROVED', aiScore: null, defenseMode: 'ZOOM' })
  expect(await db.defenseOutcomeDecision.findUniqueOrThrow({where:{sessionId_phase:{sessionId:session.id,phase:'DECISION'}}})).toMatchObject({kind:'PASSED',defenseScore:92,writtenScore:74,fileVersion:1})
  expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).state).toBe('COMPLETED')
  actor = supervisor
  expect((await questions()).status).toBe(404)
  actor = admin
  const grades = () => thesisScores(db, student.id, prefix, prefix)
  expect(await grades()).toEqual({ research: 74, defense: 92 })
  await db.thesisSubmission.update({ where: { id }, data: { aiScore: 1 } })
  expect(await grades()).toEqual({ research: 74, defense: 92 })
  expect(await thesisScores(db, student.id, null, 'another-program')).toEqual({ research: null, defense: null })
})

pgTest('active historical enrollment with a NULL written mark preserves the old calculation without changing stored records', async () => {
  const key = prefix + '-historical-null-mark'
  const admissionId = key + '-admission'
  const thesisId = key + '-research'
  const enrollmentId = key + '-enrollment'
  try {
    await db.program.create({ data: { id: key, slug: key, titleAr: 'برنامج تاريخي للاختبار', category: 'MASTERS', description: 'اختبار معزول' } })
    await db.admissionApplication.create({ data: { id: admissionId, reference: admissionId, userId: student.id,
      supervisorId: supervisor.id, programId: key, program: 'برنامج تاريخي للاختبار', fullName: student.name,
      phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test', status: 'RESULT_APPROVED' } })
    const enrollment = await db.enrollment.create({ data: { id: enrollmentId, userId: student.id, programId: key, status: 'ACTIVE' } })
    const before = await db.thesisSubmission.create({ data: { id: thesisId, admissionId, userId: student.id,
      title: 'بحث تاريخي', abstract: 'اختبار توافق الدرجات', status: 'RESULT_APPROVED', defenseStatus: 'COMPLETED',
      writtenScore: null, writtenScoreCommitteeRecorded: false, aiScore: 82, resultScore: 90, passed: true } })
    const read = () => thesisScores(db, student.id, admissionId, key)
    expect(await read()).toEqual({ research: 82, defense: 90 })
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).toEqual(before)
    expect(await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).toEqual(enrollment)
    expect(await thesisScores(db, student.id, admissionId, prefix)).toEqual({ research: null, defense: null })
    expect(await thesisScores(db, outsider.id, admissionId, key)).toEqual({ research: null, defense: null })
    await db.thesisSubmission.update({ where: { id: thesisId }, data: { aiScore: null } })
    expect(await read()).toEqual({ research: 90, defense: 90 })
    await db.thesisSubmission.update({ where: { id: thesisId }, data: { writtenScoreCommitteeRecorded: true } })
    expect(await read()).toEqual({ research: null, defense: 90 })
    await db.thesisSubmission.update({ where: { id: thesisId }, data: { writtenScore: 0 } })
    expect(await read()).toEqual({ research: 0, defense: 90 })
  } finally {
    await db.thesisSubmission.deleteMany({ where: { id: thesisId } })
    await db.enrollment.deleteMany({ where: { id: enrollmentId } })
    await db.admissionApplication.deleteMany({ where: { id: admissionId } })
    await db.program.deleteMany({ where: { id: key } })
  }
})

pgTest('managed room isolates attempt peers, signals, guest invitations and TURN authorization', async () => {
  const { GET: roomRead, POST: roomAction } = await import('@/app/api/defense/room/route')
  const { managedDefenseRoom, loadDefenseRoomResearch, managedRoomCanUseTurn } = await import('@/lib/managed-defense-room')
  const { sealStaleDefenseConnections, DEFENSE_HEARTBEAT_WINDOW_MS } = await import('@/lib/defense-connection-evidence')
  const { createDefenseGuestInvite } = await import('@/lib/defense-invites')
  const { createScheduledDefenseSession } = await import('@/lib/defense-sessions')
  const initial = await fixture('-managed-room')
  const id = initial.id
  try {
  const scheduled = await db.thesisSubmission.update({ where: { id }, data: {
    status: 'SCHEDULED', extractionStatus: 'READY', supervisorReadyVersion: 1, defenseDate: new Date(), defenseMode: 'ACADEMY',
  } })
  const old = await db.$transaction(tx => createScheduledDefenseSession(tx, scheduled, admin.id))
  await db.defenseSession.update({ where: { id: old.id }, data: { state: 'CANCELLED' } })
  const next = await db.$transaction(tx => createScheduledDefenseSession(tx, scheduled, admin.id))
  const session = await db.defenseSession.update({ where: { id: next.id }, data: {
    chairUserId: outsider.id, quorum: 1, configuredAt: new Date(), committeeRevision: 1,
    members: { create: { userId: outsider.id, nameSnapshot: outsider.name } },
  } })
  const studentPeer = prefix + '-room-student', memberPeer = prefix + '-room-member', oldPeer = prefix + '-room-old', guestPeer = prefix + '-room-guest'
  await db.defenseParticipant.create({ data: { thesisId: id, sessionId: old.id, peerId: oldPeer, userId: student.id, name: 'old', role: 'STUDENT' } })
  await db.defenseSignal.create({ data: { thesisId: id, sessionId: old.id, fromPeer: oldPeer, toPeer: studentPeer, type: 'OFFER', payload: '{}' } })
  const formerInvite = await createDefenseGuestInvite(db, { thesisId: id, sessionId: old.id, name: 'ضيف سابق', expiresAt: new Date(Date.now() + 3600000), createdById: admin.id })
  const currentInvite = await createDefenseGuestInvite(db, { thesisId: id, sessionId: session.id, name: 'ضيف حالي', expiresAt: new Date(Date.now() + 3600000), createdById: admin.id })
  const act = (fields: object) => roomAction(request({ thesisId: id, sessionId: session.id, ...fields }))
  const read = (peerId: string, sessionId = session.id) => roomRead(new NextRequest('https://academy.test/api/defense/room?' + new URLSearchParams({ thesisId: id, sessionId, peerId })))
  const guestAct = (fields: object, reading = false) => managedDefenseRoom(id, null, { sessionId: session.id, ...fields }, reading)
  actor = supervisor
  expect((await act({ action: 'access' })).status).toBe(403)
  actor = student
  expect((await act({ action: 'access', sessionId: old.id })).status).toBe(409)
  expect((await act({ action: 'join', peerId: studentPeer, sessionId: '' })).status).toBe(409)
  expect((await act({ action: 'join', peerId: studentPeer })).status).toBe(200)
  expect(await db.defenseConnectionSpan.count({ where: { sessionId: session.id, peerId: studentPeer } })).toBe(1)
  expect((await act({ action: 'join', peerId: oldPeer })).status).toBe(409)
  expect((await read(studentPeer, old.id)).status).toBe(409)
  const before = await (await read(studentPeer)).json()
  expect(before.participants.map((p: { peerId: string }) => p.peerId)).toEqual([studentPeer])
  expect(before.signals).toEqual([])
  const lastObserved = new Date(Date.now() - 30_000)
  await db.defenseConnectionSpan.updateMany({ where: { sessionId: session.id, peerId: studentPeer }, data: { joinedAt: lastObserved, lastSeenAt: lastObserved } })
  await db.defenseParticipant.updateMany({ where: { sessionId: session.id, peerId: studentPeer }, data: { lastSeenAt: lastObserved } })
  await db.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Gaza'`
    const boundary = lastObserved.getTime() + DEFENSE_HEARTBEAT_WINDOW_MS
    expect(await sealStaleDefenseConnections(tx, session.id, new Date(boundary))).toBe(0)
    expect(await sealStaleDefenseConnections(tx, session.id, new Date(boundary + 1))).toBe(1)
  })
  expect((await act({ action: 'heartbeat', peerId: studentPeer })).status).toBe(200)
  const spans = await db.defenseConnectionSpan.findMany({ where: { sessionId: session.id, peerId: studentPeer }, orderBy: { joinedAt: 'asc' } })
  expect(spans).toHaveLength(2)
  expect(spans[0]).toMatchObject({ closeReason: 'HEARTBEAT_GAP', endedAt: lastObserved, lastSeenAt: lastObserved })
  expect(spans[1].endedAt).toBeNull()
  expect(await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })).toBe(0)
  expect(await db.defenseIncident.count({ where: { sessionId: session.id } })).toBe(0)
  expect((await act({ action: 'signal', peerId: studentPeer, to: oldPeer, type: 'OFFER', payload: {} })).status).toBe(404)
  actor = outsider
  expect((await act({ action: 'join', peerId: memberPeer, name: 'forged', role: 'AGENT' })).status).toBe(200)
  expect((await act({ action: 'signal', peerId: memberPeer, to: studentPeer, type: 'OFFER', payload: { scoped: true } })).status).toBe(200)
  actor = student
  const scoped = await (await read(studentPeer)).json()
  expect(scoped.signals).toHaveLength(1)
  expect(scoped.signals[0].payload).toEqual({ scoped: true })
  expect(scoped.participants.find((p: { peerId: string }) => p.peerId === memberPeer)).toMatchObject({ role: 'COMMITTEE', name: outsider.name })
  expect((await guestAct({ action: 'join', peerId: guestPeer, inviteToken: formerInvite.token })).status).toBe(403)
  const joined = await guestAct({ action: 'join', peerId: guestPeer, inviteToken: currentInvite.token })
  expect(joined.status).toBe(200)
  const credentials = await joined.json()
  expect(typeof credentials.guestSecret).toBe('string')
  const scope = await loadDefenseRoomResearch(db, id)
  if (!scope || !scope.defenseSessions[0]) throw Error('missing fixture scope')
  expect(managedRoomCanUseTurn(scope, scope.defenseSessions[0], old.id, student, null)).toBe(false)
  expect(managedRoomCanUseTurn(scope, scope.defenseSessions[0], session.id, student, null)).toBe(true)
  expect(managedRoomCanUseTurn(scope, scope.defenseSessions[0], session.id, supervisor, null)).toBe(false)
  expect(managedRoomCanUseTurn(scope, scope.defenseSessions[0], session.id, null, formerInvite.invite)).toBe(false)
  const { GET: attendanceRead, POST: reportIncident } = await import('@/app/api/defense/attendance/route')
  const attendance = () => attendanceRead(new NextRequest('https://academy.test/api/defense/attendance?' + new URLSearchParams({ sessionId: session.id })))
  const report = { sessionId: session.id, requestId: crypto.randomUUID(), kind: 'TECHNICAL_INTERRUPTION',
    studentPresence: 'UNKNOWN', memberIds: [outsider.id], reason: 'انقطع الاتصال أثناء التجهيز', confirmedObservation: true,
    committeeRevision: 1, lifecycleRevision: 0 }
  actor = student
  expect((await attendance()).status).toBe(404)
  expect((await reportIncident(request(report))).status).toBe(403)
  actor = supervisor
  expect((await attendance()).status).toBe(404)
  expect((await reportIncident(request(report))).status).toBe(404)
  actor = outsider
  expect((await reportIncident(request({ ...report, confirmedObservation: false }))).status).toBe(400)
  expect((await reportIncident(request({ ...report, committeeRevision: 0 }))).status).toBe(409)
  expect((await reportIncident(request({ ...report, kind: 'STUDENT_NOT_PRESENT' }))).status).toBe(409)
  expect((await reportIncident(request(report))).status).toBe(200)
  const repeated = await reportIncident(request(report))
  expect(repeated.status).toBe(200)
  expect((await repeated.json()).duplicate).toBe(true)
  expect((await reportIncident(request({ ...report, reason: 'وصف مختلف لنفس الطلب' }))).status).toBe(409)
  expect(await db.defenseIncident.count({ where: { sessionId: session.id } })).toBe(1)
  const evidence = await (await attendance()).json()
  expect(evidence.spanCount).toBeGreaterThanOrEqual(4)
  expect(evidence.incidentCount).toBe(1)
  expect(JSON.stringify(evidence)).not.toContain(credentials.guestSecret)
  expect(JSON.stringify(evidence)).not.toContain(currentInvite.token)
  expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).state).toBe('SCHEDULED')
  expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).resultScore).toBeNull()
  const { DELETE: revokeGuest } = await import('@/app/api/admin/defense-invites/route')
  actor = admin
  expect((await revokeGuest(request({ id: currentInvite.invite.id }))).status).toBe(200)
  expect((await db.defenseConnectionSpan.findFirstOrThrow({ where: { sessionId: session.id, peerId: guestPeer } })).closeReason).toBe('INVITE_REVOKED')
  expect((await guestAct({ action: 'heartbeat', peerId: guestPeer, guestSecret: credentials.guestSecret })).status).toBe(403)
  await db.defenseCommitteeMember.deleteMany({ where: { sessionId: session.id, userId: outsider.id } })
  actor = outsider
  expect((await read(memberPeer)).status).toBe(403)
  actor = student
  const remaining = await (await read(studentPeer)).json()
  expect(remaining.participants.map((p: { peerId: string }) => p.peerId)).toEqual([studentPeer])
  await db.defenseSession.update({ where: { id: session.id }, data: { state: 'COMPLETED' } })
  const terminal = await act({ action: 'heartbeat', peerId: studentPeer })
  expect(terminal.status).toBe(200)
  expect((await terminal.json()).managedState).toBe('COMPLETED')
  expect(await db.defenseConnectionSpan.count({ where: { sessionId: session.id, peerId: studentPeer, endedAt: null } })).toBe(0)
  expect((await act({ action: 'access' })).status).toBe(409)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
  }
})

pgTest('admin revision notes are version scoped and updating a note does not demand another upload', async () => {
  const thesis = await fixture('-admin-revision')
  actor = admin
  const decision = { id: thesis.id, action: 'REQUEST_FINAL_REVISION', fileVersion: 1, reviewNote: 'عدّل المنهجية' }
  expect((await decide(request({ ...decision, fileVersion: 0 }))).status).toBe(409)
  expect((await decide(request(decision))).status).toBe(200)
  expect((await decide(request(decision))).status).toBe(200)
  const notices = await db.notificationOutbox.findMany({where:{idempotencyKey:{startsWith:'thesis-admin-final-revision:'+thesis.id+':'}}})
  expect(notices).toHaveLength(1)
  expect(notices[0].recipientUserId).toBe(thesis.userId)
  expect(notices[0].body).not.toContain(decision.reviewNote)
  expect(await db.thesisReviewNote.count({where:{thesisId:thesis.id,action:'REQUEST_FINAL_REVISION'}})).toBe(1)
  await db.thesisSubmission.update({ where: { id: thesis.id }, data: { fileVersion: 2 } })
  expect((await decide(request(decision))).status).toBe(409)
  expect((await decide(request({ ...decision, fileVersion: 2, reviewNote: 'ملاحظة توضيحية' }))).status).toBe(200)
  expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id } })).toMatchObject({
    fileVersion: 2, revisionRequestedVersion: 1, status: 'FINAL_NEEDS_REVISION', reviewNote: 'ملاحظة توضيحية',
  })
  await db.thesisSubmission.update({ where: { id: thesis.id }, data: { status: 'PLAN_NEEDS_REVISION' } })
  expect((await decide(request({ id: thesis.id, action: 'REQUEST_PLAN_REVISION', reviewNote: 'توضيح الخطة' }))).status).toBe(200)
  expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id } })).toMatchObject({ status: 'PLAN_NEEDS_REVISION', reviewNote: 'توضيح الخطة' })
})

pgTest('revision upload archives the old file and invalidates an in-flight analysis', async () => {
  const thesis = await fixture('-version')
  const previousAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { id: prefix }, select: { status: true } })
  await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'THESIS' } })
  const revisionEnrollment = await db.enrollment.create({ data: { id: prefix + '-revision-upload', userId: student.id, programId: prefix, status: 'ACTIVE' } })
  actor = supervisor
  expect((await review(request({ id: thesis.id, fileVersion: 1, action: 'REQUEST_FINAL_REVISION', note: 'عدّل المنهجية' }))).status).toBe(200)
  let started!: () => void
  let finish!: (summary: string) => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  summarize = () => { started(); return new Promise(resolve => { finish = resolve }) }
  const worker = processThesisStep(thesis.id)
  await waiting
  try {
    actor = student
    const id = prefix + '-upload'
    await db.thesisUploadChunk.create({ data: { thesisId: thesis.id, userId: student.id, uploadId: id, index: 0,
      data: Buffer.from('%PDF-revision').toString('base64') } })
    const form = new FormData()
    Object.entries({ thesisId: thesis.id, uploadId: id, total: '1', complete: '1', fileName: 'v2.pdf', mimeType: 'application/pdf' }).forEach(([k, v]) => form.set(k, v))
    const response = await upload(new NextRequest('https://academy.test/upload', { method: 'POST', body: form }))
    expect(response.status).toBe(200)
  } finally {
    finish('ملخص النسخة السابقة')
    await worker.catch(() => {})
    summarize = async () => 'ملخص جديد'
    await db.enrollment.delete({ where: { id: revisionEnrollment.id } })
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: previousAdmission.status } })
  }
  const current = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id }, include: { versions: true, chunks: true } })
  expect(current).toMatchObject({ fileVersion: 2, extractionStatus: 'UPLOADED', extractionCoverage: null, digest: null, chunks: [] })
  expect(current.versions).toHaveLength(1)
  expect(current.versions[0]).toMatchObject({ version: 1, storageKey: thesis.fileStorageKey })
  expect(await db.thesisAnalysisAttempt.findFirst({ where: { thesisId: thesis.id, fileVersion: 1 } })).toMatchObject({ state: 'INTERRUPTED', failureCode: 'LEASE_OR_VERSION_LOST' })
  expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, supervisor)).toBe(true)
  expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, outsider)).toBe(false)
})

pgTest('contradictory admission cannot grant file or legacy AI context access', async () => {
  const thesis = await fixture('-scope-conflict')
  const conflicting = prefix + '-conflict-admission'
  try {
    await db.admissionApplication.create({ data: { id: conflicting, reference: conflicting, userId: outsider.id, supervisorId: supervisor.id,
      programId: prefix, program: 'برنامج', fullName: outsider.name, phone: '123', country: 'PS', education: 'MASTER', email: outsider.id + '@example.test' } })
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { admissionId: conflicting, status: 'SCHEDULED',
      defenseDate: new Date(), extractionStatus: 'READY' } })
    const { GET: defenseContext } = await import('@/app/api/defense/context/route')
    const { GET: oldDefense } = await import('@/app/api/defense/route')
    const { buildDefenseOnlyContextForStudent } = await import('@/lib/defense-agent-context')
    const req = new NextRequest('https://academy.test/api/defense?thesisId=' + thesis.id)
    actor = student
    expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, student)).toBe(false)
    expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, supervisor)).toBe(false)
    expect((await defenseContext(req)).status).toBe(404)
    expect((await oldDefense(req)).status).toBe(404)
    expect(await buildDefenseOnlyContextForStudent(student.id, thesis.id)).toBeNull()
    expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, admin)).toBe(true)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id } })).admissionId).toBe(conflicting)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id: thesis.id } })
    await db.admissionApplication.deleteMany({ where: { id: conflicting } })
  }
})

async function pdfFixture(suffix: string, blankSecond = false) {
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText('Visible research text on page one')
  const second = pdf.addPage()
  if (!blankSecond) second.drawText('Visible research text on page two')
  const key = 'thesis/' + prefix + suffix
  fileBuffers.set(key, Buffer.from(await pdf.save()))
  return db.thesisSubmission.create({ data: { id: prefix + suffix, userId: student.id, admissionId: prefix,
    title: 'Coverage', abstract: 'Coverage test', status: 'SUBMITTED', fileStorageKey: key, fileMime: 'application/pdf',
    fileVersion: 1, extractionStatus: 'UPLOADED',
  } })
}

const emptyNative = (pages: readonly number[]) => pages.map(page => ({ page, text: '', textProvenance: 'NATIVE_TEXT' as const }))
const ocrText = (page: number, text = 'Readable academic research evidence on page ' + page) => ({ page, text, textProvenance: 'VISION_OCR' as const })
const loadThesis = (id: string) => db.thesisSubmission.findUniqueOrThrow({ where: { id }, include: { chunks: { orderBy: { index: 'asc' } } } })

async function runToTerminal(id: string, retry = false) {
  for (let i = 0; i < 20; i++) {
    await processThesisStep(id, retry && i === 0)
    const current = await loadThesis(id)
    if (['READY', 'FAILED'].includes(current.extractionStatus || '')) return current
  }
  throw new Error('Thesis processing did not converge')
}

for (const commit of ['not applied', 'applied before disconnect'] as const) {
  pgTest('database interruption resumes a checkpoint, with commit ' + commit, async () => {
    const thesis = await fixture('-connect-' + commit.replaceAll(' ', '-'))
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], reportGeneration: 'report-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    const summaryCount = summaryInputs.length
    const error = Object.assign(new Error('private fixture connection address'), { code: 'P1017' })
    let transaction = 0
    injectThesisTransaction = timing => {
      if (timing === 'before') transaction++
      if (transaction === 2 && timing === (commit === 'not applied' ? 'before' : 'after')) throw error
    }
    try {
      await expect(processThesisStep(thesis.id)).rejects.toBe(error)
    } finally { injectThesisTransaction = undefined }
    const interrupted = await loadThesis(thesis.id)
    expect(interrupted).toMatchObject({ fileVersion: 1, extractionStatus: 'ANALYZING', extractionCoverage: coverage, extractionError: null, extractionLockToken: null })
    const saved = commit === 'applied before disconnect'
    expect(interrupted.chunks).toMatchObject([{ attempts: saved ? 1 : 0, status: saved ? 'ANALYZED' : 'EXTRACTED' }])
    expect(await db.thesisAnalysisAttempt.findFirst({ where: { thesisId: thesis.id } })).toMatchObject({
      state: 'INTERRUPTED', failureCode: 'DB_CONNECTION_INTERRUPTED', afterPhase: 'ANALYZING',
    })
    const ready = await runToTerminal(thesis.id)
    expect(ready).toMatchObject({ fileVersion: 1, extractionStatus: 'READY', chunks: [{ attempts: 1, status: 'ANALYZED' }] })
    expect(summaryInputs.length - summaryCount).toBe(saved ? 1 : 2)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-report:' + thesis.id } } })).toBeGreaterThan(0)
    const outboxCount = await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-report:' + thesis.id } } })
    expect(await processThesisStep(thesis.id)).toEqual({ locked: true })
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-report:' + thesis.id } } })).toBe(outboxCount)
  })
}

type SettingsReadFault = 'main' | 'custom' | 'ranking' | 'paidBudget' | 'keyLimit'
type KeyCounterFault = 'write' | 'readAfterWrite' | 'dailyRead'
async function interruptAiSettingsRead(
  id: string, readFault: SettingsReadFault, code: 'P1001' | 'P2024',
  counter?: { stage: KeyCounterFault; key: string },
) {
  const error = Object.assign(new Error('isolated AI settings read'), { code })
  const failedReads: string[][] = []
  let failedCounterCalls = 0
  if (counter) keyCounterFault = (operation, window) => {
    const fail = counter.stage === 'write' ? operation === 'upsert'
      : operation === 'findUnique' && window === (counter.stage === 'dailyRead' ? 'rpd' : 'rpm')
    if (fail) { failedCounterCalls++; throw error }
    // Simulate an already exhausted minute without a clock-bound seed; the
    // real increment before the read still persists in PostgreSQL.
    if (counter.stage === 'dailyRead' && operation === 'findUnique' && window === 'rpm') return 2
  }
  const providerCalls: string[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    providerCalls.push(String(input))
    throw new Error('External network prohibited in this fixture')
  }, { preconnect: originalFetch.preconnect })
  runRealSettingsFailure = true
  // The read checks freshness against its start time, so seed the verdict first.
  const confirmed = readyFixture(counter?.key ?? 'fixture-key-not-a-real-credential')
  text_aiExports.__setTextAiSettingStoreForTests({
    async read(keys): Promise<Record<string, string>> {
      const fail = readFault === 'main' ? keys.includes('AI_TEXT_PROVIDER')
        : readFault === 'custom' ? keys.includes('AI_CUSTOM_KEY_CUSTOM_TEST')
        : readFault === 'ranking' ? keys.length === 1 && keys[0] === 'AI_AUTO_RANKING:ANALYSIS'
        : readFault === 'paidBudget' ? keys.some(key => key.startsWith('AI_PAID_SPEND:'))
        : keys.includes('AI_KEY_LIMIT:GEMINI')
      if (fail && !counter) { failedReads.push(keys); throw error }
      if (counter && keys.includes('AI_KEY_LIMIT:GEMINI')) return { 'AI_KEY_LIMIT:GEMINI': JSON.stringify({ rpm: 1, rpd: 5 }) }
      if (keys.includes('AI_AUTO_READINESS:GEMINI:gemini-2.5-flash')) return {
        'AI_AUTO_READINESS:GEMINI:gemini-2.5-flash': confirmed,
      }
      if (!keys.includes('AI_TEXT_PROVIDER')) return {}
      if (readFault === 'custom') return {
        AI_CUSTOM_PROVIDERS: JSON.stringify([{ id: 'CUSTOM_TEST', name: 'Fixture', baseUrl: 'https://fixture.example.org/v1', enabled: true, selectedModel: 'fixture-model' }]),
      }
      if (readFault === 'ranking') return { AI_AUTO_MODE_ENABLED: 'true' }
      if (readFault === 'paidBudget' || readFault === 'keyLimit') return {
        AI_AUTO_MODE_ENABLED: 'true',
        AI_PAID_USAGE_MODE: 'last_resort',
        GEMINI_API_KEY: counter?.key ?? 'fixture-key-not-a-real-credential',
        'AI_AUTO_RANKING:ANALYSIS': JSON.stringify([{
          provider: 'GEMINI', model: 'gemini-2.5-flash', costTier: readFault === 'paidBudget' ? 'paid' : 'free', score: 100,
          costEvidence: readFault === 'keyLimit' ? 'zero_price' : undefined,
        }]),
      }
      return {}
    },
    async write() {},
  })
  try {
    await expect(processThesisStep(id)).rejects.toBe(error)
    expect(failedReads).toHaveLength(counter ? 0 : 1)
    expect(failedCounterCalls).toBe(counter ? 1 : 0)
    expect(providerCalls).toHaveLength(0)
  } finally {
    keyCounterFault = undefined
    runRealSettingsFailure = false
    text_aiExports.__setTextAiSettingStoreForTests(null)
    globalThis.fetch = originalFetch
  }
}

async function expectAiSettingsInterruption(id: string) {
  const current = await loadThesis(id)
  expect(pendingExtraction).toContain(current.extractionStatus ?? '')
  expect(current.extractionLockToken).toBeNull()
  expect(current.extractionError).toBeNull()
  const interrupted = await db.thesisAnalysisAttempt.findFirst({
    where: { thesisId: id, state: 'INTERRUPTED', failureCode: 'DB_CONNECTION_INTERRUPTED' },
  })
  expect(interrupted).not.toBeNull()
  return current
}

async function runScheduledThesisToTerminal(id: string) {
  const { GET } = await import('@/app/api/cron/thesis-processing/route')
  const previousSecret = process.env.CRON_SECRET
  const secret = 'isolated-thesis-cron-' + prefix
  process.env.CRON_SECRET = secret
  // Preserve the scheduler's status/lease predicates but limit the isolated
  // test query to this fixture, not the other cases' pending theses.
  isolateScheduledThesisId = id
  try {
    for (let i = 0; i < 12; i++) {
      const result = await GET(new NextRequest('http://localhost/api/cron/thesis-processing', {
        headers: { authorization: `Bearer ${secret}` },
      }))
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({ processed: 1, failed: 0 })
      const current = await loadThesis(id)
      if (current.extractionStatus === 'READY') return current
    }
    throw new Error('Scheduled thesis processing did not converge')
  } finally {
    isolateScheduledThesisId = undefined
    if (previousSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previousSecret
  }
}

for (const readFault of ['main', 'custom', 'ranking', 'paidBudget', 'keyLimit'] as const) {
  pgTest('real AI settings read interruption resumes the same thesis chunk: ' + readFault, async () => {
    const thesis = await fixture('-ai-settings-' + readFault)
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], scientificGroups: [], questionGroups: [], reportGeneration: 'settings-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    const summaryCount = summaryInputs.length
    await interruptAiSettingsRead(thesis.id, readFault, readFault === 'main' ? 'P2024' : 'P1001')
    expect(await expectAiSettingsInterruption(thesis.id)).toMatchObject({
      fileVersion: 1, extractionStatus: 'ANALYZING', extractionCoverage: coverage,
      chunks: [{ attempts: 0, status: 'EXTRACTED' }],
    })
    const ready = readFault === 'main' ? await runScheduledThesisToTerminal(thesis.id) : await runToTerminal(thesis.id)
    expect(ready).toMatchObject({ fileVersion: 1, extractionStatus: 'READY', chunks: [{ attempts: 1, status: 'ANALYZED' }] })
    expect(summaryInputs.length - summaryCount).toBe(1)
    expect(await processThesisStep(thesis.id)).toEqual({ locked: true })
  })
}

for (const stage of ['write', 'readAfterWrite', 'dailyRead'] as const) {
  pgTest('key counter interruption stops before provider and remains resumable: ' + stage, async () => {
    const thesis = await fixture('-rate-counter-' + stage)
    const key = 'fixture-rate-key-not-a-real-credential-' + thesis.id
    const keyHash = keyHashForRateLimit(key)
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], scientificGroups: [], questionGroups: [], reportGeneration: 'rate-counter-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    try {
      await interruptAiSettingsRead(thesis.id, 'keyLimit', stage === 'write' ? 'P1001' : 'P2024', { stage, key })
      const windows = await db.keyRateWindow.findMany({ where: { keyHash }, select: { window: true, count: true } })
      // Never replay an increment after an ambiguous read failure. A
      // committed reservation stays counted, not a failed AI attempt.
      expect(windows).toEqual(stage === 'write' ? [] : [{ window: 'rpm', count: 1 }])
      expect(await expectAiSettingsInterruption(thesis.id)).toMatchObject({
        extractionStatus: 'ANALYZING', extractionCoverage: coverage,
        chunks: [{ attempts: 0, status: 'EXTRACTED' }],
      })
      const ready = await runScheduledThesisToTerminal(thesis.id)
      expect(ready).toMatchObject({
        fileVersion: 1, extractionStatus: 'READY', chunks: [{ attempts: 1, status: 'ANALYZED' }],
      })
      expect(await processThesisStep(thesis.id)).toEqual({ locked: true })
    } finally {
      await db.keyRateWindow.deleteMany({ where: { keyHash } })
    }
  })
}

for (const stage of ['beforeWrite', 'afterCommit'] as const) {
  pgTest('paid reservation disconnect preserves the thesis checkpoint: ' + stage, async () => {
    const thesis = await fixture('-paid-reservation-' + stage)
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], scientificGroups: [], questionGroups: [], reportGeneration: 'budget-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    const settings = {
      AI_AUTO_MODE_ENABLED: 'true',
      AI_PAID_USAGE_MODE: 'last_resort',
      GEMINI_API_KEY: 'fixture-paid-key-not-a-real-credential',
      'AI_AUTO_READINESS:GEMINI:gemini-2.5-flash': readyFixture('fixture-paid-key-not-a-real-credential'),
      'AI_AUTO_RANKING:ANALYSIS': JSON.stringify([{ provider: 'GEMINI', model: 'gemini-2.5-flash', costTier: 'paid', score: 100 }]),
    }
    const spend = () => db.setting.findMany({ where: { key: { startsWith: 'AI_PAID_SPEND:' } }, orderBy: { key: 'asc' } })
    const before = await spend()
    expect(before).toEqual([])
    const originalFetch = globalThis.fetch
    const providerCalls: string[] = []
    const error = Object.assign(new Error('isolated paid reservation connection failure'), { code: 'P1017' })
    let writes = 0
    let commits = 0
    try {
      for (const [key, value] of Object.entries(settings)) {
        await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
      }
      runRealSettingsFailure = true
      globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
        providerCalls.push(String(input))
        throw new Error('External network prohibited in this fixture')
      }, { preconnect: originalFetch.preconnect })
      injectPaidReservation = timing => {
        if (timing === 'beforeWrite') writes++
        else commits++
        if (timing === stage) throw error
      }
      await expect(processThesisStep(thesis.id)).rejects.toBe(error)
      expect(providerCalls).toEqual([])
      expect([writes, commits]).toEqual(stage === 'beforeWrite' ? [1, 0] : [2, 1])
      const reserved = await spend()
      expect(reserved).toHaveLength(stage === 'beforeWrite' ? 0 : 2)
      expect(reserved.every(row => Number(row.value) > 0)).toBeTrue()
      expect(await expectAiSettingsInterruption(thesis.id)).toMatchObject({
        extractionStatus: 'ANALYZING', extractionCoverage: coverage,
        chunks: [{ attempts: 0, status: 'EXTRACTED' }],
      })
      injectPaidReservation = undefined
      runRealSettingsFailure = false
      expect(await runScheduledThesisToTerminal(thesis.id)).toMatchObject({
        extractionStatus: 'READY', chunks: [{ attempts: 1, status: 'ANALYZED' }],
      })
      expect(await spend()).toEqual(reserved)
    } finally {
      injectPaidReservation = undefined
      runRealSettingsFailure = false
      globalThis.fetch = originalFetch
      await db.setting.deleteMany({ where: { OR: [{ key: { in: Object.keys(settings) } }, { key: { startsWith: 'AI_PAID_SPEND:' } }] } })
    }
  })
}


const aiSettingPrefixes = ['AI_AUTO_RANKING:', 'AI_AUTO_CAPABILITY_PROBES:', 'AI_AUTO_READINESS:', 'AI_AUTO_TASK_PREFLIGHT:', 'AI_MODELS_AVAILABLE:', 'AI_MODEL_STATS:', 'AI_MODEL_HEALTH:', 'AI_PAID_SPEND:', 'AI_AUTO_LAST_SUCCESS:']
const clearAiFixtureSettings = (extra: string[] = []) => db.setting.deleteMany({ where: { OR: [
  { key: { in: ['AI_AUTO_MODE_ENABLED', 'AI_PAID_USAGE_MODE', 'GEMINI_API_KEY', 'AI_AUTO_TASK_BOOTSTRAP_LAST_RUN', ...extra] } },
  ...aiSettingPrefixes.map(prefix => ({ key: { startsWith: prefix } })),
] } })

for (const stage of ['beforeWrite', 'afterCommit'] as const) {
  pgTest('second paid JSON-repair reservation disconnect preserves the thesis checkpoint: ' + stage, async () => {
    const thesis = await fixture('-paid-repair-reservation-' + stage)
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], scientificGroups: [], questionGroups: [], reportGeneration: 'repair-budget-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    await processThesisStep(thesis.id) // mocked chunk summary; synthesis below is the real JSON call
    const before = await loadThesis(thesis.id)
    expect(before.chunks).toMatchObject([{ attempts: 1, status: 'ANALYZED' }])
    const settings = {
      AI_AUTO_MODE_ENABLED: 'true',
      AI_PAID_USAGE_MODE: 'last_resort',
      GEMINI_API_KEY: 'fixture-paid-key-not-a-real-credential',
      'AI_AUTO_READINESS:GEMINI:gemini-2.5-flash': readyFixture('fixture-paid-key-not-a-real-credential'),
      'AI_AUTO_RANKING:ANALYSIS': JSON.stringify([{ provider: 'GEMINI', model: 'gemini-2.5-flash', costTier: 'paid', score: 100 }]),
    }
    const spend = () => db.setting.findMany({ where: { key: { startsWith: 'AI_PAID_SPEND:' } }, orderBy: { key: 'asc' } })
    await clearAiFixtureSettings()
    const originalFetch = globalThis.fetch
    const error = Object.assign(new Error('isolated repair reservation connection failure'), { code: 'P1017' })
    let writes = 0, commits = 0, completions = 0
    let firstSpend: Awaited<ReturnType<typeof spend>> = []
    try {
      for (const [key, value] of Object.entries(settings)) {
        await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
      }
      runRealSettingsFailure = true
      globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        if (url.includes(':generateContent')) {
          completions++
          firstSpend = await spend()
          return Response.json({ candidates: [{ content: { parts: [{ text: 'not json at all' }] } }] })
        }
        if (url.includes('/v1beta/models')) return Response.json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] })
        throw new Error('External network prohibited in this fixture')
      }, { preconnect: originalFetch.preconnect })
      injectPaidReservation = timing => {
        if (timing === 'beforeWrite') writes++
        else commits++
        // Writes 1-2 / commit 1 are the completed first call. The fault
        // is inside the JSON-repair reservation itself.
        if (stage === 'beforeWrite' ? writes === 3 : commits === 2) throw error
      }
      await expect(processThesisStep(thesis.id)).rejects.toBe(error)
      expect(completions).toBe(1) // first call happened; no immediate repair call
      expect([writes, commits]).toEqual(stage === 'beforeWrite' ? [3, 1] : [4, 2])
      expect(firstSpend).toHaveLength(2)
      const reserved = await spend()
      if (stage === 'beforeWrite') {
        expect(reserved).toEqual(firstSpend) // rolled back: only the first call counts
      } else {
        // Ambiguous acknowledgement, proven here to have committed: both
        // reservations stay counted exactly once, never compensated away
        // and never replayed inside the interrupted request.
        expect(reserved).toHaveLength(2)
        expect(reserved.map((row, i) => Number(row.value) > Number(firstSpend[i].value))).toEqual([true, true])
        expect(Number(reserved[0].value)).toBe(Number(reserved[1].value))
      }
      const interrupted = await expectAiSettingsInterruption(thesis.id)
      expect(interrupted).toMatchObject({ extractionStatus: 'ANALYZING', chunks: [{ attempts: 1, status: 'ANALYZED' }] })
      expect(interrupted.extractionCoverage).toEqual(before.extractionCoverage) // no UNAVAILABLE, no sealed group
      injectPaidReservation = undefined
      runRealSettingsFailure = false
      expect(await runScheduledThesisToTerminal(thesis.id)).toMatchObject({ extractionStatus: 'READY' })
      expect(await spend()).toEqual(reserved)
    } finally {
      injectPaidReservation = undefined
      runRealSettingsFailure = false
      globalThis.fetch = originalFetch
      await clearAiFixtureSettings()
    }
  })
}

for (const stage of ['probes', 'stats', 'write', 'write-existing'] as const) {
  pgTest('internal auto bootstrap connection error preserves and really resumes the thesis checkpoint: ' + stage, async () => {
    const thesis = await fixture('-auto-bootstrap-' + stage)
    const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], scientificGroups: [], questionGroups: [], reportGeneration: 'bootstrap-fixture' }
    await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
    await clearAiFixtureSettings()
    const originalFetch = globalThis.fetch
    const error = Object.assign(new Error('isolated bootstrap connection failure'), { code: stage === 'write' || stage === 'write-existing' ? 'P2024' : 'P1017' })
    let faults = 0, discoveries = 0, completions = 0
    try {
      for (const [key, value] of Object.entries({
        AI_AUTO_MODE_ENABLED: 'true', GEMINI_API_KEY: 'fixture-key-not-a-real-credential',
        'AI_AUTO_READINESS:GEMINI:gemini-2.5-flash': readyFixture('fixture-key-not-a-real-credential'),
        // An existing but empty ranking still requires bootstrap, and exercises the CAS update path.
        ...(stage === 'write-existing' ? { 'AI_AUTO_RANKING:CHAT': '[]' } : {}),
      })) {
        await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
      }
      runRealSettingsFailure = true
      globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        if (url.includes(':generateContent')) {
          completions++
          return Response.json({ candidates: [{ content: { parts: [{ text: 'ملخص المقطع بعد استئناف حقيقي' }] } }] })
        }
        if (url.includes('/v1beta/models')) {
          discoveries++
          return Response.json({ models: [{ pricing: { input: 0, output: 0 }, name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] })
        }
        throw new Error('External network prohibited in this fixture')
      }, { preconnect: originalFetch.preconnect })
      injectSetting = (operation, keys) => {
        const hit = stage === 'probes' ? operation === 'findMany' && keys.includes('AI_AUTO_CAPABILITY_PROBES:GEMINI')
          : stage === 'stats' ? operation === 'findMany' && keys.some(key => key.startsWith('AI_MODEL_STATS:'))
          : operation === (stage === 'write-existing' ? 'updateMany' : 'executeRaw') && keys.some(key => key.startsWith('AI_AUTO_RANKING:'))
        if (hit && faults++ === 0) throw error
      }
      // Empty ranking, configured provider, successful catalog discovery,
      // then the fault inside bootstrap itself: the database error must
      // escape, not become AutoNoModel.
      await expect(processThesisStep(thesis.id)).rejects.toBe(error)
      expect([faults, discoveries, completions]).toEqual([1, 1, 0])
      expect(await expectAiSettingsInterruption(thesis.id)).toMatchObject({
        extractionStatus: 'ANALYZING', extractionCoverage: coverage,
        chunks: [{ attempts: 0, status: 'EXTRACTED' }],
      })
      // The interrupted worker released its own bootstrap claim, so the
      // next real run is not parked in BOOTSTRAP_IN_PROGRESS.
      expect(await db.setting.findUnique({ where: { key: 'AI_AUTO_TASK_BOOTSTRAP_LAST_RUN' } })).toBeNull()
      injectSetting = undefined
      await processThesisStep(thesis.id) // real re-bootstrap + real completion
      expect([discoveries, completions]).toEqual([2, 1])
      expect(await loadThesis(thesis.id)).toMatchObject({ chunks: [{ attempts: 1, status: 'ANALYZED' }] })
      runRealSettingsFailure = false
      expect(await runScheduledThesisToTerminal(thesis.id)).toMatchObject({ extractionStatus: 'READY' })
    } finally {
      injectSetting = undefined
      runRealSettingsFailure = false
      globalThis.fetch = originalFetch
      await clearAiFixtureSettings()
    }
  })
}

pgTest('real AI settings read interruption does not spend a thesis OCR page attempt', async () => {
  const thesis = await pdfFixture('-ocr-settings')
  nativeOverride = emptyNative
  try {
    await interruptAiSettingsRead(thesis.id, 'main', 'P2024')
    expect(await expectAiSettingsInterruption(thesis.id)).toMatchObject({
      fileVersion: 1, extractionPagesDone: 0,
      extractionCoverage: { cursor: 0, failures: [] }, chunks: [],
    })
    const calls: number[][] = []
    ocrOverride = pages => { calls.push([...pages]); return pages.map(page => ocrText(page)) }
    const ready = await runToTerminal(thesis.id)
    expect(ready).toMatchObject({ fileVersion: 1, extractionPagesDone: 2, extractionStatus: 'READY' })
    expect(calls).toEqual([[1, 2]])
  } finally {
    nativeOverride = null
    ocrOverride = null
  }
})

pgTest('real AI settings read interruption leaves the thesis question checkpoint unsealed', async () => {
  const thesis = await fixture('-question-settings')
  const startingPrivateCalls = privateInputs.length
  await processThesisStep(thesis.id) // chunk
  await processThesisStep(thesis.id) // synthesis
  await processThesisStep(thesis.id) // scientific group
  const before = await loadThesis(thesis.id)
  expect(before.extractionCoverage).toMatchObject({ questionGroups: [], scientificGroups: [expect.any(Object)] })
  await interruptAiSettingsRead(thesis.id, 'main', 'P1001')
  const interrupted = await expectAiSettingsInterruption(thesis.id)
  expect(interrupted.extractionCoverage).toEqual(before.extractionCoverage)
  expect(privateInputs).toHaveLength(startingPrivateCalls)
  const ready = await runToTerminal(thesis.id)
  expect(ready).toMatchObject({
    fileVersion: 1, extractionStatus: 'READY',
    extractionCoverage: { questionGroups: [{ status: 'COMPLETE' }] },
  })
  expect(privateInputs.length - startingPrivateCalls).toBe(1)
  expect(await db.thesisPreparationQuestion.count({ where: { thesisId: thesis.id } })).toBe(1)
})

pgTest('an unavailable database during cleanup leaves a recoverable lease', async () => {
  const thesis = await fixture('-cleanup-connection')
  const coverage = { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [], reportGeneration: 'cleanup-fixture' }
  await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionCoverage: coverage } })
  let transactions = 0
  const primary = Object.assign(new Error('interrupted mutation'), { code: 'P1017' })
  const duringCleanup = Object.assign(new Error('connection still unavailable'), { code: 'P1001' })
  injectThesisTransaction = timing => {
    if (timing === 'before' && ++transactions >= 2) throw transactions === 2 ? primary : duringCleanup
  }
  injectThesisRelease = () => { throw duringCleanup }
  try {
    await expect(processThesisStep(thesis.id)).rejects.toBe(primary)
  } finally {
    injectThesisTransaction = undefined
    injectThesisRelease = undefined
  }
  const interrupted = await loadThesis(thesis.id)
  expect(interrupted).toMatchObject({ extractionStatus: 'ANALYZING', extractionCoverage: coverage, chunks: [{ status: 'EXTRACTED', attempts: 0 }] })
  expect(interrupted.extractionLockToken).toBeTruthy()
  expect(await processThesisStep(thesis.id)).toEqual({ locked: true })
  await db.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionLockedUntil: new Date(Date.now() - 1000) } })
  expect(await runToTerminal(thesis.id)).toMatchObject({ extractionStatus: 'READY', chunks: [{ status: 'ANALYZED', attempts: 1 }] })
  expect(await db.thesisAnalysisAttempt.findUnique({ where: { token: interrupted.extractionLockToken! } })).toMatchObject({ state: 'INTERRUPTED', failureCode: 'LEASE_REPLACED' })
})

pgTest('partial OCR never counts a missing page as read or labels the partial report READY', async () => {
  const thesis = await pdfFixture('-partial-ocr')
  nativeOverride = emptyNative
  const calls: number[][] = []
  ocrOverride = pages => { calls.push([...pages]); return pages.includes(1) ? [ocrText(1)] : [] }
  try {
    await processThesisStep(thesis.id)
    expect(await loadThesis(thesis.id)).toMatchObject({ extractionPagesDone: 1, extractionTotalPages: 2, extractionStatus: 'EXTRACTING' })
    const result = await runToTerminal(thesis.id)
    expect(calls).toEqual([[1, 2], [2], [2]])
    expect(result).toMatchObject({ extractionStatus: 'FAILED', extractionPagesDone: 1, extractionTotalPages: 2 })
    expect(result.extractionError).toContain('الصفحات 2')
    expect(result.digest).not.toBeNull()
    expect(result.extractionCoverage).toMatchObject({ fileVersion: 1, failures: [{ page: 2, attempts: 3 }] })
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-report:' + thesis.id } } })).toBe(0)
  } finally { nativeOverride = null; ocrOverride = null }
})

pgTest('a genuinely blank PDF page is counted separately, not as an OCR failure', async () => {
  const thesis = await pdfFixture('-blank-page', true)
  nativeOverride = emptyNative
  const calls: number[][] = []
  ocrOverride = pages => { calls.push([...pages]); return pages.map(page => ocrText(page)) }
  try {
    const result = await runToTerminal(thesis.id)
    expect(calls).toEqual([[1]])
    expect(result).toMatchObject({ extractionStatus: 'READY', extractionPagesDone: 2, extractionTotalPages: 2, extractionError: null })
    expect(result.extractionCoverage).toMatchObject({ blankPages: [2], failures: [] })
    expect(result.chunks.every(chunk => chunk.pageStart === 1)).toBe(true)
  } finally { nativeOverride = null; ocrOverride = null }
})

pgTest('a missing page is recovered by an individual retry and the final report covers both pages', async () => {
  const thesis = await pdfFixture('-retry-page')
  nativeOverride = emptyNative
  const calls: number[][] = []
  ocrOverride = pages => { calls.push([...pages]); return pages.length > 1 ? [ocrText(2)] : pages.map(page => ocrText(page)) }
  try {
    const result = await runToTerminal(thesis.id)
    expect(calls).toEqual([[1, 2], [1]])
    expect(result).toMatchObject({ extractionStatus: 'READY', extractionPagesDone: 2, extractionTotalPages: 2, extractionError: null })
    expect(result.extractionCoverage).toMatchObject({ failures: [] })
    expect(result.chunks.map(chunk => [chunk.index, chunk.pageStart])).toEqual([[0, 1], [1, 2]])
  } finally { nativeOverride = null; ocrOverride = null }
})

pgTest('a long source line reaches analysis in full and long synthesis inputs are grouped without slicing', async () => {
  const thesis = await pdfFixture('-long-line', true)
  const marker = 'END_OF_SOURCE_7013'
  const line = 'Research methods include interviews, surveys, and independently reviewed evidence. '.repeat(90) + marker
  expect(line.length).toBeGreaterThan(6000)
  summaryInputs.length = 0
  nativeOverride = pages => pages.map(page => ({ page, text: page === 1 ? line : '', textProvenance: 'NATIVE_TEXT' as const }))
  ocrOverride = pages => pages.map(page => ocrText(page, line))
  try {
    const result = await runToTerminal(thesis.id)
    expect(result.extractionStatus).toBe('READY')
    expect(result.chunks.map(chunk => chunk.text).join('')).toBe(line)
    expect(result.chunks.every(chunk => chunk.text.length <= 4000)).toBe(true)
    expect(summaryInputs.some(input => input.includes(marker))).toBe(true)
    const summaries = Array.from({ length: 17 }, (_, index) => ({ index, summary: 'S'.repeat(1700) + 'END_' + index }))
    const groups = groupThesisSummaries(summaries)
    expect(groups.length).toBeGreaterThan(1)
    expect(groups.every(group => group.input.length <= 24000)).toBe(true)
    expect(groups.map(group => group.input).join('\n\n')).toBe(summaries.map(chunk => '#' + chunk.index + '\n' + chunk.summary).join('\n\n'))
  } finally { nativeOverride = null; ocrOverride = null }
})

pgTest('automatic eligibility checks the scoped academic gate and queues each recipient only once', async () => {
  const enrollmentId = prefix + '-eligibility'
  await db.program.create({ data: { id: enrollmentId, slug: enrollmentId, titleAr: 'برنامج التأهل', category: 'MASTERS', description: 'اختبار' } })
  try {
    await db.enrollment.create({ data: { id: enrollmentId, userId: student.id, programId: enrollmentId, status: 'ACTIVE' } })
    await db.admissionApplication.create({ data: { id: enrollmentId, reference: enrollmentId, programId: enrollmentId,
      userId: student.id, supervisorId: supervisor.id, program: 'برنامج التأهل', fullName: student.name, phone: '123',
      country: 'PS', education: 'MASTER', email: student.id + '@example.test', status: 'SUPERVISOR_ASSIGNED' } })
    const open = async () => ({ required: true, open: true, reasons: [], cumulative: 40 })
    const approved = await db.thesisSubmission.create({ data: { userId: student.id, admissionId: enrollmentId,
      title: 'بحث سابق', abstract: 'اختبار', status: 'RESULT_APPROVED' } })
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId, open)).toBe(false)
    await db.thesisSubmission.delete({ where: { id: approved.id } })
    const key = 'thesis-eligible:' + enrollmentId
    const events = () => db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: key } } })
    // The real gate rejects the missing frozen academic snapshot.
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId)).toBe(false)
    expect(await events()).toHaveLength(0)
    const denied = async () => ({ required: true, open: false, reasons: ['missing approval'], cumulative: null })
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId, denied)).toBe(false)
    expect(await events()).toHaveLength(0)
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId, open)).toBe(true)
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId, open)).toBe(true)
    const rows = await events()
    expect(rows).toHaveLength(3)
    expect(rows.map(row => row.recipientUserId).filter(Boolean).sort()).toEqual([student.id, supervisor.id].sort())
    expect(rows.some(row => row.recipientRole === 'ADMINS')).toBe(true)
    await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'COMPLETED' } })
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId, open)).toBe(false)
    expect(await events()).toHaveLength(3)
  } finally {
    await db.thesisSubmission.deleteMany({ where: { admissionId: enrollmentId } })
    await db.enrollment.deleteMany({ where: { id: enrollmentId } })
    await db.admissionApplication.deleteMany({ where: { id: enrollmentId } })
    await db.program.delete({ where: { id: enrollmentId } })
  }
})

pgTest('graduation readiness queues only lawful final-semester admin notices and rolls back failed writes', async () => {
  const { enqueueReadyGraduationAdminNotice } = await import('@/lib/semester-decision')
  const id = prefix + '-graduation-notice'
  const now = new Date('2026-01-02T12:00:00Z')
  const eventPrefix = 'graduation-ready-to-approve:' + id + ':'
  const events = () => db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: eventPrefix } }, orderBy: { createdAt: 'asc' } })
  const notice = (expectedSemester = 2) => enqueueReadyGraduationAdminNotice(db, { enrollmentId: id, expectedSemester, now })
  try {
    await db.program.create({ data: { id, slug: id, titleAr: 'برنامج اختبار التخرج', description: 'Synthetic fixture', category: 'MASTERS', semestersCount: 2, maxStudyDays: 100 } })
    await db.enrollment.create({ data: { id, userId: student.id, programId: id, status: 'ACTIVE', createdAt: new Date('2026-01-01T12:00:00Z') } })
    const graduation = await db.graduationRequest.create({ data: { id, enrollmentId: id, userId: student.id, programId: id, status: 'PENDING', ready: true, score: 80 } })
    expect(await notice()).toBe(false)
    expect(await events()).toHaveLength(0)
    await db.semesterDecision.create({ data: { enrollmentId: id, semester: 2, status: 'RAISED', raiseSource: 'DEADLINE' } })
    expect(await notice()).toBe(false)
    expect(await events()).toHaveLength(0)
    await db.semesterDecision.update({ where: { enrollmentId_semester: { enrollmentId: id, semester: 2 } }, data: { raiseSource: 'STUDENT' } })
    expect(await notice(1)).toBe(false)
    await db.graduationRequest.update({ where: { id }, data: { ready: false } })
    expect(await notice()).toBe(false)
    await db.graduationRequest.update({ where: { id }, data: { ready: true } })
    await expect(db.$transaction(async tx => {
      expect(await enqueueReadyGraduationAdminNotice(tx, { enrollmentId: id, expectedSemester: 2, now })).toBe(true)
      throw Error('synthetic graduation notice transaction rollback')
    })).rejects.toThrow('synthetic graduation notice transaction rollback')
    expect(await events()).toHaveLength(0)
    await Promise.all([notice(), notice(), notice()])
    const first = await events()
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({
      idempotencyKey: eventPrefix + graduation.id + ':80', kind: 'GRADUATION_READY_FOR_REVIEW',
      recipientRole: 'ADMINS', recipientUserId: null, status: 'PENDING',
    })
    expect(first[0].body).not.toContain(student.id)
    await db.graduationRequest.update({ where: { id }, data: { status: 'APPROVED', score: 90 } })
    expect(await notice()).toBe(false)
    expect(await events()).toHaveLength(1)
    expect(await db.certificate.count({ where: { enrollmentId: id } })).toBe(0)
  } finally {
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: eventPrefix } } })
    await db.semesterDecision.deleteMany({ where: { enrollmentId: id } })
    await db.graduationRequest.deleteMany({ where: { enrollmentId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
  }
})

pgTest('admin can search and page all research beyond the old 60-record limit', async () => {
  const token = prefix + '-pagination'
  await db.thesisSubmission.createMany({ data: Array.from({ length: 65 }, (_, i) => ({
    id: token + '-' + i, admissionId: prefix, userId: student.id, title: 'أبحاث ' + token, abstract: 'Pagination fixture',
    status: i === 0 ? 'RESULT_APPROVED' : 'PLAN_SUBMITTED',
    createdAt: new Date(2026, 0, 1, 0, i),
  })) })
  const list = (params: Record<string, string>) => listTheses(new NextRequest('https://academy.test/api/admin/thesis?' + new URLSearchParams(params)))
  actor = admin
  try {
    const result = await list({ q: 'ابحاث ' + token, page: '7', pageSize: '10', status: 'ALL' })
    expect(result.status).toBe(200)
    const payload = await result.json()
    expect(payload.pagination).toMatchObject({ filtered: 65, page: 7, pageSize: 10 })
    expect(payload.pagination.total).toBeGreaterThanOrEqual(65)
    expect(payload.theses.map((item: { id: string }) => item.id)).toEqual([4, 3, 2, 1, 0].map(i => token + '-' + i))
    const active = await (await list({ q: token, status: 'ACTIVE', page: '999', pageSize: '10' })).json()
    expect(active.pagination).toMatchObject({ filtered: 64, page: 7 })
    expect(active.theses).toHaveLength(4)
    expect(active.theses.every((item: { status: string }) => item.status !== 'RESULT_APPROVED')).toBe(true)
    const approved = await (await list({ q: token, status: 'RESULT_APPROVED' })).json()
    expect(approved.pagination.filtered).toBe(1)
    expect(approved.theses[0].id).toBe(token + '-0')
    const literal = await (await list({ q: token + '%' })).json()
    expect(literal.pagination.filtered).toBe(0)
    expect((await list({ pageSize: '101' })).status).toBe(400)
    actor = outsider
    expect((await list({ q: token })).status).toBe(403)
  } finally {
    actor = student
    await db.thesisSubmission.deleteMany({ where: { id: { startsWith: token } } })
  }
})


pgTest('thesis extensions are scoped, reasoned, idempotent and enforce the final submission deadline', async () => {
  const admissionId = prefix + '-extension'
  const programId = admissionId
  const enrollmentId = admissionId
  const thesisId = admissionId
  const original = new Date(Date.now() - 7 * 86400000)
  const reason = 'احتاج إلى وقت إضافي لاستكمال مراجعة المراجع'
  const requestIds: string[] = []
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج اختبار التمديد', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id: enrollmentId, userId: student.id, programId, status: 'ACTIVE', extensionDays: 3 } })
  deadlineGateIds.add(enrollmentId)
  await db.admissionApplication.create({ data: { id: admissionId, reference: admissionId, userId: student.id, supervisorId: supervisor.id,
    programId, program: 'برنامج اختبار التمديد', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER',
    email: student.id + '@example.test', status: 'THESIS', thesisDeadline: original } })
  const abstract = 'هذا ملخص طويل لبحث علمي مستقل يكفي لاختبار شروط التسليم النهائي.'
  await db.thesisSubmission.create({ data: { id: thesisId, admissionId, userId: student.id, title: 'عنوان البحث', abstract,
    status: 'PLAN_APPROVED', fileStorageKey: 'thesis/' + thesisId, fileVersion: 1 } })
  const proposal = { admissionId, requestedDays: 15, reason }
  const final = (fileVersion = 1) => submitThesis(request({ admissionId, stage: 'FINAL', thesisId, fileVersion, title: 'عنوان البحث', abstract }))
  const load = () => studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + admissionId))
  try {
    actor = student
    expect((await final()).status).toBe(409)
    expect(await (await load()).json()).toMatchObject({ deadline: { expired: true, remainingDays: 0 }, extensionRequests: [] })
    // Another program/admission cannot borrow this grant; no deadline is
    // invented for an older admission whose stored deadline is null.
    expect((await readThesisDeadline(db, { id: prefix, thesisDeadline: null }, enrollmentId)).effective).toBeNull()
    actor = outsider
    expect((await requestExtension(request(proposal))).status).toBe(403)
    expect((await listExtensions(new NextRequest('https://academy.test/api/admin/thesis/extensions'))).status).toBe(403)
    actor = student
    expect((await requestExtension(request({ ...proposal, admissionId: 'foreign' }))).status).toBe(409)
    expect((await requestExtension(request({ ...proposal, reason: 'قصير' }))).status).toBe(400)
    const submitted = await Promise.all([requestExtension(request(proposal)), requestExtension(request(proposal))])
    const payloads = await Promise.all(submitted.map(response => response.json()))
    expect(submitted.every(response => response.status === 200)).toBe(true)
    const first = payloads[0].request.id as string
    requestIds.push(first)
    expect(payloads[1].request.id).toBe(first)
    expect(payloads.filter(payload => payload.created)).toHaveLength(1)
    expect((await final()).status).toBe(409)
    expect((await (await load()).json()).extensionRequests[0]).toMatchObject({ id: first, status: 'PENDING' })
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-extension:' + first } } })).toBe(2)
    const rejection = { requestId: first, action: 'REJECT', adminNote: 'السبب غير كاف' }
    expect((await decideExtension(request(rejection))).status).toBe(403)
    actor = admin
    expect((await decideExtension(request({ ...rejection, adminNote: '' }))).status).toBe(400)
    expect((await decideExtension(request(rejection))).status).toBe(200)
    expect((await decideExtension(request(rejection))).status).toBe(409)
    actor = student
    expect((await final()).status).toBe(409)
    const next = await requestExtension(request({ ...proposal, requestedDays: 20 }))
    expect(next.status).toBe(200)
    const second = (await next.json()).request.id as string
    requestIds.push(second)
    actor = admin
    const list = await listExtensions(new NextRequest('https://academy.test/api/admin/thesis/extensions?status=PENDING'))
    expect(list.status).toBe(200)
    expect((await list.json()).requests.some((item: { id: string }) => item.id === second)).toBe(true)
    const approval = { requestId: second, action: 'APPROVE', grantedDays: 10, adminNote: 'اعتماد تمديد استثنائي' }
    expect((await decideExtension(request(approval))).status).toBe(200)
    expect((await decideExtension(request(approval))).status).toBe(409)
    const granted = await db.thesisExtensionRequest.findUniqueOrThrow({ where: { id: second } })
    expect(granted).toMatchObject({ status: 'APPROVED', grantedDays: 10, decidedById: admin.id, originalDeadline: original })
    expect(granted.validUntil!.getTime() - granted.decidedAt!.getTime()).toBe(10 * 86400000)
    const untouched = await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })
    expect(untouched).toMatchObject({ extensionDays: 3, renewedUntil: null, status: 'ACTIVE' })
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).thesisDeadline).toEqual(original)
    expect((await readThesisDeadline(db, { id: admissionId, thesisDeadline: original }, prefix + '-eligibility')).expired).toBe(true)
    actor = student
    const loaded = await (await load()).json()
    expect(loaded.deadline).toMatchObject({ expired: false, effective: granted.validUntil!.toISOString() })
    expect(loaded.extensionRequests.some((item: { id: string; status: string }) => item.id === first && item.status === 'REJECTED')).toBe(true)
    await db.thesisSubmission.update({ where: { id: thesisId }, data: { fileVersion: 2, fileStorageKey: 'thesis/replacement' } })
    expect((await final(1)).status).toBe(409)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).status).toBe('PLAN_APPROVED')
    expect((await final(2)).status).toBe(200)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).status).toBe('SUBMITTED')
    await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'COMPLETED' } })
    expect((await requestExtension(request(proposal))).status).toBe(409)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-extension:' + second + ':decision' } })).toBe(1)
    const fixed = new Date('2026-01-01T00:00:00Z')
    expect(extendedThesisDeadline(new Date('2026-02-01T00:00:00Z'), 3, fixed).toISOString()).toBe('2026-02-04T00:00:00.000Z')
  } finally {
    actor = student
    deadlineGateIds.delete(enrollmentId)
    const requests = await db.thesisExtensionRequest.findMany({ where: { admissionId }, select: { id: true } })
    for (const item of requests) if (!requestIds.includes(item.id)) requestIds.push(item.id)
    for (const id of requestIds) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-extension:' + id } } })
    await db.thesisExtensionRequest.deleteMany({ where: { admissionId } })
    await db.thesisSubmission.deleteMany({ where: { id: thesisId } })
    await db.enrollment.deleteMany({ where: { id: enrollmentId } })
    await db.admissionApplication.deleteMany({ where: { id: admissionId } })
    await db.program.deleteMany({ where: { id: programId } })
  }
})


const { buildHumanSupervisorAssignedStudentsContext } = await import('@/lib/human-supervisor-context')
const { findScheduledStudentDefense } = await import('@/lib/defense-agent-context')

pgTest('assigned supervisor and defense contexts isolate different program research and private messages', async () => {
  const other = prefix + '-scope-other'
  const second = prefix + '-scope-second'
  const own = prefix + '-scope-own'
  const hiddenTitle = 'PRIVATE_SECOND_PROGRAM_RESEARCH_' + prefix
  const visibleTitle = 'ASSIGNED_RESEARCH_' + prefix
  const hiddenMessage = 'PRIVATE_SECOND_PROGRAM_MESSAGE_' + prefix
  const visibleMessage = 'ASSIGNED_MESSAGE_' + prefix
  await db.program.create({ data: { id: other, slug: other, titleAr: 'برنامج منفصل', category: 'MASTERS', description: 'اختبار' } })
  await db.admissionApplication.create({ data: { id: second, reference: second, userId: student.id, supervisorId: outsider.id,
    programId: other, program: 'برنامج منفصل', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test', status: 'THESIS' } })
  await db.thesisSubmission.create({ data: { id: second, admissionId: second, userId: student.id, title: hiddenTitle, abstract: 'محتوى اختبار', status: 'SCHEDULED', defenseDate: new Date(), extractionStatus: 'READY' } })
  await db.thesisSubmission.create({ data: { id: own, admissionId: prefix, userId: student.id, title: visibleTitle, abstract: 'محتوى اختبار', status: 'SCHEDULED', defenseDate: new Date(), extractionStatus: 'READY' } })
  await db.supervisorChannelMessage.createMany({ data: [
    { id: second, admissionId: second, studentId: student.id, supervisorId: outsider.id, senderRole: 'STUDENT', scope: 'SUPERVISION', content: hiddenMessage },
    { id: own, admissionId: prefix, studentId: student.id, supervisorId: supervisor.id, senderRole: 'STUDENT', scope: 'SUPERVISION', content: visibleMessage },
  ] })
  try {
    const context = await buildHumanSupervisorAssignedStudentsContext(supervisor.id)
    expect(context).toContain(visibleTitle)
    expect(context).toContain(visibleMessage)
    expect(context).not.toContain(hiddenTitle)
    expect(context).not.toContain(hiddenMessage)
    expect(await findScheduledStudentDefense(student.id)).toBeNull()
    expect((await findScheduledStudentDefense(student.id, second))?.id).toBe(second)
    expect(await findScheduledStudentDefense(outsider.id, second)).toBeNull()
    await db.thesisSubmission.deleteMany({ where: { id: own } })
    const after = await buildHumanSupervisorAssignedStudentsContext(supervisor.id)
    expect(after).not.toContain(hiddenTitle)
    expect(after).not.toContain(hiddenMessage)
  } finally {
    await db.supervisorChannelMessage.deleteMany({ where: { id: { in: [own, second] } } })
    await db.thesisSubmission.deleteMany({ where: { id: { in: [own, second] } } })
    await db.admissionApplication.deleteMany({ where: { id: second } })
    await db.program.deleteMany({ where: { id: other } })
  }
})


const { deriveThesisJourney } = await import('@/lib/thesis-journey')

test('student timeline distinguishes pending title, deadline, incomplete analysis, old readiness and history', () => {
  const gate = { open: true, reasons: [] }
  const state = (facts: Parameters<typeof deriveThesisJourney>[0], stage: string) => deriveThesisJourney(facts).find(item => item.id === stage)?.state
  expect(deriveThesisJourney({ gate }).length).toBe(12)
  expect(state({ gate, titleRequest: { status: 'PENDING' } }, 'titleApproval')).toBe('CURRENT')
  expect(state({ gate, titleScopeClear: false }, 'title')).toBe('BLOCKED')
  expect(state({ gate, deadlineExpired: true, thesis: { status: 'PLAN_APPROVED' } }, 'submission')).toBe('ATTENTION')
  const partial = { gate, thesis: { status: 'SUBMITTED', downloadUrl: '/file', fileVersion: 2, supervisorReadyVersion: 1, extractionStatus: 'FAILED' } }
  expect(state(partial, 'analysis')).toBe('ATTENTION')
  expect(state(partial, 'review')).toBe('BLOCKED')
  expect(state({ ...partial, thesis: { ...partial.thesis, extractionStatus: 'READY' } }, 'review')).toBe('CURRENT')
  expect(state({ ...partial, thesis: { ...partial.thesis, extractionStatus: 'READY', supervisorReadyVersion: 2 } }, 'review')).toBe('DONE')
  expect(state({ gate, thesis: { status: 'RESULT_APPROVED', passed: false } }, 'result')).toBe('ATTENTION')
  expect(state({ gate, thesis: { status: 'RESULT_APPROVED', passed: true } }, 'graduation')).toBe('CURRENT')
  expect(state({ gate, thesis: { status: 'RESULT_APPROVED' } }, 'analysis')).toBe('HISTORICAL')
})


const { GET: staffTitles, POST: titleAction } = await import('@/app/api/supervisor/thesis-titles/route')
const { POST: proposeTitle } = await import('@/app/api/thesis/topics/route')
const { hasDelegatedTitleAuthority } = await import('@/lib/thesis-title-authority')

test('title approval delegation expires on reassignment and is specific to the supervisor', () => {
  const granted = new Date('2026-11-01T10:00:00Z')
  const scope = { supervisorId: supervisor.id, supervisorAt: new Date('2026-10-01'), titleApprovalSupervisorId: supervisor.id, titleApprovalGrantedAt: granted }
  expect(hasDelegatedTitleAuthority(scope, supervisor.id)).toBe(true)
  expect(hasDelegatedTitleAuthority(scope, outsider.id)).toBe(false)
  expect(hasDelegatedTitleAuthority({ ...scope, supervisorAt: new Date('2026-11-02') }, supervisor.id)).toBe(false)
  expect(hasDelegatedTitleAuthority({ ...scope, supervisorId: outsider.id }, supervisor.id)).toBe(false)
})

pgTest('optional staff title offers preserve student choice and require explicit scoped delegation for review', async () => {
  const id = prefix + '-title-offer'
  const reason = 'عنوان مقترح مناسب للتخصص الأكاديمي'
  const title = 'دراسة تطبيقية للابتكار المؤسسي'
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج العناوين', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: student.id, programId: id, status: 'ACTIVE' } })
  deadlineGateIds.add(id)
  await db.admissionApplication.create({ data: { id, reference: id, userId: student.id, supervisorId: supervisor.id,
    programId: id, program: 'برنامج العناوين', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test',
    status: 'THESIS', supervisorAt: new Date() } })
  const call = (body: object) => titleAction(request({ admissionId: id, rationale: reason, ...body }))
  const get = () => staffTitles(new NextRequest('https://academy.test/api/supervisor/thesis-titles?admissionId=' + id))
  try {
    actor = outsider
    expect((await get()).status).toBe(404)
    expect((await call({ action: 'SUGGEST', title })).status).toBe(403)
    actor = supervisor
    expect((await call({ action: 'SET_DELEGATION', enabled: true })).status).toBe(403)
    // The real staff gate must not trust the mocked submission gate when
    // this registration has no confirmed frozen rules.
    expect((await call({ action: 'SUGGEST', title })).status).toBe(409)
    expect(await db.thesisTitleSuggestion.count({ where: { admissionId: id } })).toBe(0)
    expect((await (await get()).json())).toMatchObject({ researchRequired: null, canInitiateResearch: false, offerScope: null })
    actor = admin
    expect((await call({ action: 'SET_DELEGATION', enabled: true })).status).toBe(409)
    expect((await call({ action: 'ASSIGN_MANDATORY', title, policyConfirmed: true, policyReference: 'QA-RULES' })).status).toBe(409)
    expect((await call({ action: 'SET_DELEGATION', enabled: false })).status).toBe(200)
    const enrollment = await db.enrollment.findUniqueOrThrow({ where: { id } })
    expect(await captureEnrollmentSnapshot(db, enrollment, 'ENROLLMENT')).not.toBeNull()
    const frozen = await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId: id } })
    // Simulate an exempt registration in this isolated fixture only.
    await db.enrollmentRulesSnapshot.update({ where: { enrollmentId: id }, data: {
      weightsJson: JSON.stringify({ semester1_quizzes: 20, semester1_exam: 30, semester2_quizzes: 20, semester2_exam: 30 }),
      requirementsJson: JSON.stringify({ semestersCount: 2, requiredComponents: ['semester1_exam', 'semester2_exam'] }),
    } })
    expect((await call({ action: 'SUGGEST', title })).status).toBe(409)
    expect((await call({ action: 'SET_DELEGATION', enabled: true })).status).toBe(409)
    expect((await (await get()).json())).toMatchObject({ researchRequired: false, canInitiateResearch: false, offerScope: null })
    expect(await db.thesisTitleSuggestion.count({ where: { admissionId: id } })).toBe(0)
    await db.enrollmentRulesSnapshot.update({ where: { enrollmentId: id }, data: {
      weightsJson: frozen.weightsJson, requirementsJson: frozen.requirementsJson,
    } })
    // Enrollment has a unique student/program identity, but two applications
    // can point to it. Both supervisors must see the write gate closed.
    const duplicateId = id + '-duplicate'
    await db.admissionApplication.create({ data: {
      id: duplicateId, reference: duplicateId, userId: student.id, supervisorId: outsider.id,
      programId: id, program: 'برنامج العناوين', fullName: student.name, phone: '123', country: 'PS',
      education: 'MASTER', email: student.id + '@example.test', status: 'THESIS', supervisorAt: new Date(),
    } })
    try {
      actor = supervisor
      expect((await (await get()).json())).toMatchObject({ ambiguousRegistration: true, canInitiateResearch: false, canReview: false, offerScope: null })
      expect((await call({ action: 'SUGGEST', title })).status).toBe(409)
      actor = outsider
      const duplicate = await staffTitles(new NextRequest('https://academy.test/api/supervisor/thesis-titles?admissionId=' + duplicateId))
      expect(duplicate.status).toBe(200)
      expect(await duplicate.json()).toMatchObject({ ambiguousRegistration: true, canInitiateResearch: false, offerScope: null })
      actor = student
      for (const ambiguousId of [id, duplicateId]) {
        const view = await (await studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + ambiguousId))).json()
        expect(view.thesisGate.open).toBe(false)
        expect(view.titleScopeClear).toBe(false)
        expect((await submitThesis(request({ admissionId: ambiguousId, stage: 'PLAN', title, abstract: 'ملخص طويل لاختبار منع الالتباس في تسجيل البحث العلمي لنفس البرنامج الدراسي.' }))).status).toBe(403)
      }
      expect(await db.thesisSubmission.count({ where: { admissionId: { in: [id, duplicateId] } } })).toBe(0)
      expect(await db.thesisTitleSuggestion.count({ where: { admissionId: { in: [id, duplicateId] } } })).toBe(0)
    } finally {
      await db.admissionApplication.delete({ where: { id: duplicateId } })
    }
    actor = supervisor
    const offer = await call({ action: 'SUGGEST', title })
    expect(offer.status).toBe(200)
    const suggestionId = (await offer.json()).suggestion.id as string
    expect((await (await call({ action: 'SUGGEST', title })).json()).suggestion.id).toBe(suggestionId)
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.thesisSubmission.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-title-suggestion:' + suggestionId } })).toBe(1)
    actor = admin
    const anotherOffer = await call({ action: 'SUGGEST', title: 'عنوان إداري اختياري آخر' })
    expect(anotherOffer.status).toBe(200)
    actor = student
    const view = await (await studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + id))).json()
    expect(view.titleSuggestions).toHaveLength(2)
    const rejected = await proposeTitle(request({ admissionId: id, programId: id, suggestionId: 'foreign', rationale: reason }))
    expect(rejected.status).toBe(409)
    const picked = await proposeTitle(request({ admissionId: id, programId: id, suggestionId, proposedTitle: 'محاولة تبديل العنوان', rationale: reason }))
    expect(picked.status).toBe(200)
    const pickedRequest = (await picked.json()).request
    expect(pickedRequest).toMatchObject({ admissionId: id, proposedTitle: title, status: 'PENDING' })
    expect((await db.thesisTitleSuggestion.findUniqueOrThrow({ where: { id: suggestionId } })).acceptedRequestId).toBe(pickedRequest.id)
    actor = supervisor
    const reviewRequest = { action: 'REVIEW', requestId: pickedRequest.id, status: 'APPROVED' }
    expect((await call(reviewRequest)).status).toBe(409)
    actor = admin
    expect((await call({ action: 'SET_DELEGATION', enabled: true })).status).toBe(200)
    actor = supervisor
    expect((await (await get()).json()).canReview).toBe(true)
    actor = admin
    expect((await call({ action: 'SET_DELEGATION', enabled: false })).status).toBe(200)
    actor = supervisor
    expect((await call(reviewRequest)).status).toBe(409)
    actor = admin
    expect((await call({ action: 'SET_DELEGATION', enabled: true })).status).toBe(200)
    actor = outsider
    expect((await call(reviewRequest)).status).toBe(403)
    actor = supervisor
    expect((await call(reviewRequest)).status).toBe(200)
    expect(await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: pickedRequest.id } })).toMatchObject({ status: 'APPROVED', reviewedById: supervisor.id })
    expect(await db.thesisSubmission.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.auditLog.count({ where: { entityId: id, action: 'GRANT_THESIS_TITLE_APPROVAL' } })).toBe(2)
    expect(await db.auditLog.count({ where: { entityId: id, action: 'REVOKE_THESIS_TITLE_APPROVAL' } })).toBe(2)
    // An old offer remains withdrawable even if its academic rules cannot be verified.
    const spare = (await anotherOffer.json()).suggestion.id
    const noticeCount = await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-title-suggestion:' + spare } })
    await db.enrollmentRulesSnapshot.delete({ where: { enrollmentId: id } })
    actor = admin
    expect((await call({ action: 'WITHDRAW', suggestionId: spare })).status).toBe(200)
    expect((await db.thesisTitleSuggestion.findUniqueOrThrow({ where: { id: spare } })).status).toBe('WITHDRAWN')
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-title-suggestion:' + spare } })).toBe(noticeCount)
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    const offers = await db.thesisTitleSuggestion.findMany({ where: { admissionId: id }, select: { id: true } })
    for (const offer of offers) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: 'thesis-title-suggestion:' + offer.id } })
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: id }, { entityId: { in: offers.map(item => item.id) } }] } })
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.thesisTitleSuggestion.deleteMany({ where: { admissionId: id } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
  }
})


const { parseAssistedThesisTitles } = await import('@/lib/thesis-title-assistance')
const { POST: assistTitles } = await import('@/app/api/thesis/topics/assist/route')
const exampleTitle = {
  title: 'أثر التحول الرقمي في جودة الأداء المؤسسي',
  rationale: 'يلائم التخصص والاهتمام بأداء المؤسسات الصغيرة',
  methodology: 'دراسة حالة باستخدام المقابلات والاستبيانات',
}

test('AI title assistance accepts only bounded distinct structured proposals and never a model decision', () => {
  const result = parseAssistedThesisTitles(JSON.stringify({ topics: [
    { ...exampleTitle, status: 'APPROVED', adminNote: 'fake' },
    { ...exampleTitle, title: 'اثر التحول الرقمي في جودة الأداء المؤسسي' },
    { ...exampleTitle, title: 'س'.repeat(261) },
    { ...exampleTitle, methodology: {} },
    { ...exampleTitle, title: 'تقييم أثر الأتمتة في كفاءة الخدمات العامة' },
  ] }))
  expect(result).toEqual([exampleTitle, { ...exampleTitle, title: 'تقييم أثر الأتمتة في كفاءة الخدمات العامة' }])
  expect(() => parseAssistedThesisTitles('provider output')).toThrow()
  expect(() => parseAssistedThesisTitles(JSON.stringify({ topics: [exampleTitle] }), exampleTitle.title)).toThrow()
  expect(() => parseAssistedThesisTitles(JSON.stringify({ status: 'APPROVED' }))).toThrow()
})

pgTest('AI title assistance uses only the owned eligible program and remains optional on provider failure', async () => {
  const id = prefix + '-title-ai'
  const otherId = id + '-other'
  const ownProgram = 'AI_OWN_CURRICULUM_' + prefix
  const privateProgram = 'AI_OTHER_CURRICULUM_' + prefix
  const interests = 'أثر التحول الرقمي على المؤسسات الصغيرة'
  await db.program.createMany({ data: [
    { id, slug: id, titleAr: ownProgram, category: 'MASTERS', description: 'الإدارة والتطوير المؤسسي' },
    { id: otherId, slug: otherId, titleAr: privateProgram, category: 'MASTERS', description: 'تخصص آخر' },
  ] })
  await db.enrollment.create({ data: { id, userId: student.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.createMany({ data: [
    { id, reference: id, userId: student.id, programId: id, program: ownProgram, fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test', status: 'THESIS' },
    { id: otherId, reference: otherId, userId: student.id, programId: otherId, program: privateProgram, fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test', status: 'THESIS' },
  ] })
  deadlineGateIds.add(id)
  const call = (fields: object = {}) => assistTitles(request({ admissionId: id, interests, ...fields }))
  const previousCount = titleAssistInputs.length
  try {
    actor = outsider
    expect((await call()).status).toBe(403)
    actor = student
    expect((await call({ admissionId: 'foreign' })).status).toBe(403)
    expect((await call({ programId: otherId })).status).toBe(403)
    expect((await call({ admissionId: otherId })).status).toBe(403)
    expect(titleAssistInputs.length).toBe(previousCount)
    titleAssistReply = async () => JSON.stringify({ topics: [exampleTitle] })
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ topics: [exampleTitle], advisoryOnly: true })
    expect(titleAssistInputs.at(-1)).toContain(ownProgram)
    expect(titleAssistInputs.at(-1)).toContain(interests)
    expect(titleAssistInputs.at(-1)).not.toContain(privateProgram)
    expect(titleAssistInputs.at(-1)).not.toContain(student.id)
    expect(titleAssistInputs.at(-1)).not.toContain(student.id + '@example.test')
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.thesisTitleSuggestion.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.thesisTopic.count({ where: { programId: id } })).toBe(0)
    titleAssistReply = async () => { throw new Error('private provider diagnostic') }
    const failed = await call()
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('private provider diagnostic')
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(0)
    const manual = await proposeTitle(request({ admissionId: id, programId: id, proposedTitle: exampleTitle.title, rationale: exampleTitle.rationale }))
    expect(manual.status).toBe(200)
    expect((await manual.json()).request.status).toBe('PENDING')
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    titleAssistReply = async () => JSON.stringify({ topics: [] })
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.thesisTitleSuggestion.deleteMany({ where: { admissionId: id } })
    await db.thesisTopic.deleteMany({ where: { programId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id: { in: [id, otherId] } } })
    await db.program.deleteMany({ where: { id: { in: [id, otherId] } } })
  }
})


pgTest('mandatory title needs an explicit admin academic decision, cannot be bypassed, and release preserves approval', async () => {
  const id = prefix + '-mandatory-title'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب اختبار الإلزام' }
  const decisionAdmin = { id: id + '-admin', role: 'ADMIN', name: 'إدارة اختبار الإلزام' }
  const title = 'أثر الإدارة الرقمية في تحسين الخدمات المؤسسية'
  const rationale = 'قرار أكاديمي موثق يحدد مجال البحث لهذا التسجيل'
  const policyReference = 'TEST-ACADEMIC-DECISION-001'
  const abstract = 'ملخص خطة البحث العلمي في مجال الإدارة الرقمية وتطوير جودة الخدمات المؤسسية.'
  await db.user.createMany({ data: [learner, decisionAdmin].map(u => ({ ...u, email: u.id + '@example.test', password: 'fixture' })) })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج اختبار الإلزام', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id,
    programId: id, program: 'برنامج اختبار الإلزام', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER',
    email: learner.id + '@example.test', status: 'THESIS', supervisorAt: new Date() } })
  deadlineGateIds.add(id)
  expect(await captureEnrollmentSnapshot(db, await db.enrollment.findUniqueOrThrow({ where: { id } }), 'ENROLLMENT')).not.toBeNull()
  const assign = { action: 'ASSIGN_MANDATORY', title, policyReference, policyConfirmed: true }
  const act = (body: object) => titleAction(request({ admissionId: id, rationale, ...body }))
  const propose = () => proposeTitle(request({ admissionId: id, programId: id, proposedTitle: 'عنوان بديل مستقل مناسب للتخصص', rationale }))
  const load = () => studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + id))
  try {
    actor = supervisor
    expect((await act(assign)).status).toBe(403)
    actor = decisionAdmin
    expect((await act({ ...assign, policyConfirmed: false })).status).toBe(400)
    expect((await act({ ...assign, policyReference: '' })).status).toBe(400)
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(0)
    const result = await act(assign)
    expect(result.status).toBe(200)
    const mandated = (await result.json()).request
    expect(mandated).toMatchObject({ admissionId: id, proposedTitle: title, status: 'APPROVED', mandatoryPolicyRef: policyReference, reviewedById: decisionAdmin.id })
    expect((await act(assign)).status).toBe(409)
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(1)
    expect(await db.thesisSubmission.count({ where: { admissionId: id } })).toBe(0)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-mandatory-title:' + mandated.id + ':assigned' } })).toBe(1)
    expect((await act({ action: 'REVIEW', requestId: mandated.id, status: 'NEEDS_REVISION', adminNote: rationale })).status).toBe(409)
    actor = supervisor
    expect((await act({ action: 'REVOKE_MANDATORY', requestId: mandated.id })).status).toBe(403)
    expect((await act({ action: 'SUGGEST', title: 'عنوان مختلف' })).status).toBe(409)
    actor = learner
    expect((await (await load()).json()).titleRequests[0]).toMatchObject({ mandatoryPolicyRef: policyReference, proposedTitle: title })
    expect((await propose()).status).toBe(409)
    const aiCalls = titleAssistInputs.length
    expect((await assistTitles(request({ admissionId: id, interests: 'التحول الرقمي وجودة المؤسسات' }))).status).toBe(409)
    expect(titleAssistInputs.length).toBe(aiCalls)
    const plan = (newTitle: string, topicRequestId?: string) => submitThesis(request({ admissionId: id, title: newTitle, abstract, stage: 'PLAN', topicRequestId }))
    expect((await plan('عنوان بديل', mandated.id)).status).toBe(409)
    expect((await plan(title)).status).toBe(409)
    actor = decisionAdmin
    expect((await act({ action: 'REVOKE_MANDATORY', requestId: mandated.id })).status).toBe(200)
    expect((await act({ action: 'REVOKE_MANDATORY', requestId: mandated.id })).status).toBe(409)
    const released = await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: mandated.id } })
    expect(released).toMatchObject({ proposedTitle: title, status: 'APPROVED', reviewedById: decisionAdmin.id,
      mandatoryPolicyRef: policyReference, mandatoryRevokedById: decisionAdmin.id, mandatoryRevocationReason: rationale })
    expect(released.mandatoryRevokedAt).not.toBeNull()
    expect(await db.auditLog.count({ where: { entityId: mandated.id, action: 'ASSIGN_MANDATORY_THESIS_TITLE' } })).toBe(1)
    expect(await db.auditLog.count({ where: { entityId: mandated.id, action: 'REVOKE_MANDATORY_THESIS_TITLE' } })).toBe(1)
    actor = learner
    expect((await plan(title, mandated.id)).status).toBe(200)
    expect((await db.thesisSubmission.findFirst({ where: { admissionId: id } }))?.title).toBe(title)
    const alternate = await propose()
    expect(alternate.status).toBe(200)
    expect((await alternate.json()).request.status).toBe('PENDING')
    actor = decisionAdmin
    expect((await act(assign)).status).toBe(409)
    expect((await db.thesisSubmission.findFirst({ where: { admissionId: id } }))?.title).toBe(title)
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    const requests = await db.thesisTopicRequest.findMany({ where: { admissionId: id }, select: { id: true } })
    for (const item of requests) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-mandatory-title:' + item.id + ':' } } })
    await db.auditLog.deleteMany({ where: { entityId: { in: requests.map(item => item.id) } } })
    await db.thesisSubmission.deleteMany({ where: { admissionId: id } })
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: { in: [learner.id, decisionAdmin.id] } } })
  }
})


pgTest('post-upload title change is version-bound and archives the previous research without stale writes', async () => {
  const id = prefix + '-title-change'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب تغيير العنوان' }
  const decisionAdmin = { id: id + '-admin', role: 'ADMIN', name: 'إدارة اختبار تغيير العنوان' }
  const oldTitle = 'تقييم أثر التحول الرقمي في أداء المؤسسات'
  const newTitle = 'تقييم كفاءة الإدارة الرقمية في الخدمات العامة'
  const reason = 'تغيير مجال الدراسة بعد مراجعة المنهجية ومصادر البيانات'
  const abstract = 'الخطة الأصلية للبحث العلمي وتتضمن المنهجية والأهداف ومبررات الدراسة التطبيقية.'
  const oldKey = 'thesis/' + id + '/original.pdf'
  await db.user.createMany({ data: [learner, decisionAdmin].map(u => ({ ...u, email: u.id + '@example.test', password: 'fixture' })) })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج تغيير العنوان', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id,
    programId: id, program: 'برنامج تغيير العنوان', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER',
    email: learner.id + '@example.test', status: 'THESIS', supervisorAt: new Date() } })
  const priorApproval = await db.thesisTopicRequest.create({ data: { admissionId: id, userId: learner.id, programId: id,
    proposedTitle: oldTitle, status: 'APPROVED', reviewedById: decisionAdmin.id, reviewedAt: new Date(Date.now() - 10000),
    createdAt: new Date(Date.now() - 10000),
  } })
  await db.thesisSubmission.create({ data: {
    id, admissionId: id, userId: learner.id, title: oldTitle, abstract, status: 'SUBMITTED',
    fileStorageKey: oldKey, fileVersion: 1, fileName: 'original.pdf', fileMime: 'application/pdf',
    extractionStatus: 'READY', supervisorReadyVersion: 1, extractionPagesDone: 1, extractionTotalPages: 1,
    digest: { problem: 'تقرير النسخة الأصلية' }, extractionCoverage: { fileVersion: 1, cursor: 1, failures: [], blankPages: [], synthesis: [] },
    chunks: { create: { index: 0, text: 'نص البحث السابق', summary: 'ملخص سابق', status: 'ANALYZED' } },
  } })
  deadlineGateIds.add(id)
  expect(await captureEnrollmentSnapshot(db, await db.enrollment.findUniqueOrThrow({ where: { id } }), 'ENROLLMENT')).not.toBeNull()
  const propose = (fields: object = {}) => proposeTitle(request({ admissionId: id, programId: id, proposedTitle: newTitle, rationale: reason, postUploadChange: true, thesisId: id, fileVersion: 1, ...fields }))
  const decideTitle = (requestId: string, status: string, fields: object = {}) => titleAction(request({ action: 'REVIEW', admissionId: id, requestId, status, adminNote: reason, fileVersion: 1, ...fields }))
  const view = () => studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + id))
  let finish: ((summary: string) => void) | undefined
  let worker: Promise<unknown> | undefined
  try {
    actor = learner
    expect((await (await view()).json()).canRequestUploadedTitleChange).toBe(true)
    expect((await propose({ postUploadChange: false })).status).toBe(409)
    expect((await propose({ fileVersion: 99 })).status).toBe(409)
    const initial = await propose()
    expect(initial.status).toBe(200)
    const first = (await initial.json()).request
    expect(first).toMatchObject({ changeFromThesisId: id, changeFromFileVersion: 1, changeFromTitle: oldTitle, status: 'PENDING' })
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).title).toBe(oldTitle)
    expect(await db.thesisFileVersion.count({ where: { thesisId: id } })).toBe(0)
    actor = admin
    expect((await decide(request({ id, action: 'SCHEDULE', fileVersion: 1, defenseDate: new Date(Date.now() + 86400000).toISOString(), committee: JSON.stringify(['عضو']), defenseMode: 'ACADEMY' }))).status).toBe(409)
    actor = supervisor
    expect((await decideTitle(first.id, 'APPROVED')).status).toBe(409)
    actor = decisionAdmin
    expect((await decideTitle(first.id, 'APPROVED', { fileVersion: 99 })).status).toBe(409)
    expect((await decideTitle(first.id, 'REJECTED')).status).toBe(200)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: oldTitle, abstract, fileStorageKey: oldKey, fileVersion: 1, supervisorReadyVersion: 1, extractionStatus: 'READY' })
    actor = learner
    const next = await propose()
    expect(next.status).toBe(200)
    const second = (await next.json()).request
    // An old worker still analyzing the same file must lose its lease once
    // the approved title change removes that file from the active research.
    await db.thesisSubmission.update({ where: { id }, data: { extractionStatus: 'ANALYZING', supervisorReadyVersion: null } })
    await db.thesisChunk.updateMany({ where: { thesisId: id }, data: { status: 'EXTRACTED' } })
    await db.thesisUploadChunk.create({ data: { thesisId: id, userId: learner.id, uploadId: id + '-stale', index: 0, fileVersion: 1, data: Buffer.from('%PDF-stale').toString('base64') } })
    let started!: () => void
    const waiting = new Promise<void>(resolve => { started = resolve })
    summarize = () => { started(); return new Promise(resolve => { finish = resolve }) }
    worker = processThesisStep(id)
    await waiting
    actor = decisionAdmin
    expect((await decideTitle(second.id, 'APPROVED')).status).toBe(200)
    finish?.('نتيجة متأخرة من النسخة القديمة')
    await worker.catch(() => {})
    worker = undefined
    const archived = await db.thesisSubmission.findUniqueOrThrow({ where: { id }, include: { versions: true, chunks: true } })
    expect(archived).toMatchObject({ title: newTitle, abstract: '', status: 'PLAN_NEEDS_REVISION', fileVersion: 2, titleRevision: 1,
      fileStorageKey: null, digest: null, extractionStatus: null, extractionLockToken: null, supervisorReadyVersion: null, chunks: [] })
    expect(archived.versions).toHaveLength(1)
    expect(archived.versions[0]).toMatchObject({ storageKey: oldKey, version: 1, archivedTitle: oldTitle, archivedAbstract: abstract,
      titleChangeRequestId: second.id, digest: { problem: 'تقرير النسخة الأصلية' }, researchSnapshot: { supervisorReadyVersion: null, summaries: [{ index: 0, summary: 'ملخص سابق' }] } })
    expect(await db.thesisUploadChunk.count({ where: { thesisId: id } })).toBe(0)
    expect(await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: priorApproval.id } })).toMatchObject({ proposedTitle: oldTitle, status: 'APPROVED' })
    expect(await db.auditLog.count({ where: { entityId: second.id, action: 'REVIEW_POST_UPLOAD_TITLE_CHANGE' } })).toBe(1)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-title-change:' + second.id + ':decision:APPROVED' } })).toBe(1)
    expect(await canAccessStorageKeyWithClient(db, oldKey, learner)).toBe(true)
    expect(await canAccessStorageKeyWithClient(db, oldKey, supervisor)).toBe(true)
    expect(await canAccessStorageKeyWithClient(db, oldKey, outsider)).toBe(false)
    actor = learner
    const loaded = await (await view()).json()
    expect(loaded.thesis.versions[0]).toMatchObject({ archivedTitle: oldTitle, archivedAbstract: abstract, downloadUrl: '/api/files/' + oldKey })
    expect((await submitThesis(request({ admissionId: id, title: oldTitle, abstract, stage: 'PLAN', topicRequestId: priorApproval.id }))).status).toBe(409)
    expect((await submitThesis(request({ admissionId: id, title: newTitle, abstract, stage: 'PLAN', topicRequestId: second.id }))).status).toBe(200)
    actor = admin
    expect((await decide(request({ id, action: 'APPROVE_PLAN', planVersion: 1 }))).status).toBe(200)
    actor = learner
    const oldUpload = new FormData()
    Object.entries({ thesisId: id, uploadId: id + '-stale', total: '1', complete: '1', fileVersion: '1', fileName: 'old.pdf', mimeType: 'application/pdf' }).forEach(([k, v]) => oldUpload.set(k, v))
    expect((await upload(new NextRequest('https://academy.test/upload', { method: 'POST', body: oldUpload }))).status).toBe(409)
    oldUpload.delete('fileVersion')
    expect((await upload(new NextRequest('https://academy.test/upload', { method: 'POST', body: oldUpload }))).status).toBe(409)
    const fresh = new FormData()
    Object.entries({ thesisId: id, uploadId: id + '-fresh', total: '1', index: '0', fileVersion: '2', fileName: 'new.pdf', mimeType: 'application/pdf' }).forEach(([k, v]) => fresh.set(k, v))
    fresh.set('chunk', new File(['%PDF-new'], 'new.pdf', { type: 'application/pdf' }))
    expect((await upload(new NextRequest('https://academy.test/upload', { method: 'POST', body: fresh }))).status).toBe(200)
    const complete = new FormData()
    Object.entries({ thesisId: id, uploadId: id + '-fresh', total: '1', complete: '1', fileVersion: '2', fileName: 'new.pdf', mimeType: 'application/pdf' }).forEach(([k, v]) => complete.set(k, v))
    expect((await upload(new NextRequest('https://academy.test/upload', { method: 'POST', body: complete }))).status).toBe(200)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: newTitle, fileVersion: 3, extractionStatus: 'UPLOADED', status: 'PLAN_APPROVED' })
    expect(await db.thesisFileVersion.count({ where: { thesisId: id } })).toBe(1)
  } finally {
    finish?.('ملخص اختبار')
    if (worker) await worker.catch(() => {})
    summarize = async () => 'ملخص جديد'
    actor = student
    deadlineGateIds.delete(id)
    const requests = await db.thesisTopicRequest.findMany({ where: { admissionId: id }, select: { id: true } })
    for (const item of requests) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-title-change:' + item.id + ':' } } })
    await db.auditLog.deleteMany({ where: { entityId: { in: requests.map(item => item.id) } } })
    await db.thesisUploadChunk.deleteMany({ where: { thesisId: id } })
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: { in: [learner.id, decisionAdmin.id] } } })
  }
})


pgTest('staff post-upload title offers remain optional and cannot be adopted for a different file generation', async () => {
  const id = prefix + '-uploaded-offer'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب مقترحات التغيير' }
  const reason = 'مقترح لتطوير إشكالية البحث وفق مراجعة الملف'
  const oldTitle = 'أثر التقنية على أداء المؤسسات'
  const suggestedTitle = 'قياس أثر الأتمتة على جودة الخدمات المؤسسية'
  await db.user.create({ data: { ...learner, email: learner.id + '@example.test', password: 'fixture' } })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج المقترحات بعد الرفع', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id, programId: id,
    program: 'برنامج المقترحات بعد الرفع', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER', email: learner.id + '@example.test', status: 'THESIS' } })
  await db.thesisSubmission.create({ data: { id, admissionId: id, userId: learner.id, title: oldTitle, abstract: 'خطة البحث الأصلية',
    status: 'PLAN_APPROVED', fileStorageKey: 'thesis/' + id, fileVersion: 1, fileName: 'original.pdf', extractionStatus: 'READY' } })
  deadlineGateIds.add(id)
  expect(await captureEnrollmentSnapshot(db, await db.enrollment.findUniqueOrThrow({ where: { id } }), 'ENROLLMENT')).not.toBeNull()
  const act = (fields: object = {}) => titleAction(request({ admissionId: id, action: 'SUGGEST', title: suggestedTitle, rationale: reason,
    postUploadChange: true, thesisId: id, fileVersion: 1, ...fields }))
  const accept = (suggestionId: string, fileVersion: number) => proposeTitle(request({ admissionId: id, programId: id, suggestionId,
    proposedTitle: 'محاولة تغيير المقترح', rationale: reason, postUploadChange: true, thesisId: id, fileVersion }))
  const view = () => studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + id))
  try {
    actor = outsider
    expect((await act()).status).toBe(403)
    actor = supervisor
    expect((await act({ postUploadChange: false })).status).toBe(409)
    expect((await act({ fileVersion: 99 })).status).toBe(409)
    const result = await act()
    expect(result.status).toBe(200)
    const first = (await result.json()).suggestion
    expect(first).toMatchObject({ changeFromThesisId: id, changeFromFileVersion: 1, changeFromTitle: oldTitle, status: 'OFFERED' })
    expect(await db.thesisTopicRequest.count({ where: { admissionId: id } })).toBe(0)
    actor = learner
    expect((await (await view()).json()).titleSuggestions.map((item: { id: string }) => item.id)).toEqual([first.id])
    await db.thesisSubmission.update({ where: { id }, data: { fileVersion: 2, fileStorageKey: 'thesis/' + id + '-updated' } })
    expect((await (await view()).json()).titleSuggestions).toEqual([])
    expect((await accept(first.id, 2)).status).toBe(409)
    actor = supervisor
    const fresh = await act({ fileVersion: 2 })
    expect(fresh.status).toBe(200)
    const second = (await fresh.json()).suggestion
    expect(second.id).not.toBe(first.id)
    expect(second.changeFromFileVersion).toBe(2)
    actor = learner
    expect((await (await view()).json()).titleSuggestions.map((item: { id: string }) => item.id)).toEqual([second.id])
    const chosen = await accept(second.id, 2)
    expect(chosen.status).toBe(200)
    const proposed = (await chosen.json()).request
    expect(proposed).toMatchObject({ status: 'PENDING', proposedTitle: suggestedTitle, changeFromThesisId: id, changeFromFileVersion: 2 })
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: oldTitle, status: 'PLAN_APPROVED', fileVersion: 2 })
    expect(await db.thesisFileVersion.count({ where: { thesisId: id } })).toBe(0)
    expect(await db.thesisTitleSuggestion.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: 'OFFERED', acceptedRequestId: null })
    expect(await db.thesisTitleSuggestion.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ status: 'ACCEPTED', acceptedRequestId: proposed.id })
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    const offers = await db.thesisTitleSuggestion.findMany({ where: { admissionId: id }, select: { id: true } })
    const requests = await db.thesisTopicRequest.findMany({ where: { admissionId: id }, select: { id: true } })
    for (const item of offers) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: 'thesis-title-suggestion:' + item.id } })
    for (const item of requests) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-title-change:' + item.id + ':' } } })
    await db.auditLog.deleteMany({ where: { entityId: { in: offers.map(item => item.id) } } })
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.thesisTitleSuggestion.deleteMany({ where: { admissionId: id } })
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: learner.id } })
  }
})


const { GET: planHistory } = await import('@/app/api/thesis/plan-history/route')

pgTest('plan revisions preserve submitted text and record only decisions for the reviewed version', async () => {
  const id = prefix + '-plan-history'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب سجل الخطط' }
  const title = 'دراسة تطوير جودة الخدمات المؤسسية'
  const firstText = 'الخطة الأولى تتضمن وصف مشكلة البحث وأهدافه ومنهجية دراسة المؤسسات وتحليل البيانات.'
  const secondText = 'الخطة الثانية تضيف عينة محددة ومعايير واضحة لتحليل النتائج ومقارنة أداء المؤسسات.'
  await db.user.create({ data: { ...learner, email: learner.id + '@example.test', password: 'fixture' } })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج سجل الخطط', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id, programId: id,
    program: 'برنامج سجل الخطط', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER',
    email: learner.id + '@example.test', status: 'THESIS' } })
  const approved = await db.thesisTopicRequest.create({ data: { admissionId: id, userId: learner.id, programId: id, proposedTitle: title, status: 'APPROVED' } })
  deadlineGateIds.add(id)
  let thesisId = ''
  const submit = (abstract: string, planVersion: number) => submitThesis(request({ admissionId: id, title, abstract, stage: 'PLAN', topicRequestId: approved.id, planVersion }))
  const decidePlan = (action: string, version?: number, reviewNote?: string) => decide(request({ id: thesisId, action, planVersion: version, reviewNote }))
  const history = () => planHistory(new NextRequest('https://academy.test/api/thesis/plan-history?thesisId=' + thesisId))
  try {
    actor = learner
    const first = await submit(firstText, 0)
    expect(first.status).toBe(200)
    const row = (await first.json()).thesis
    thesisId = row.id
    expect(row.planVersion).toBe(1)
    actor = admin
    expect((await decidePlan('APPROVE_PLAN')).status).toBe(409)
    expect((await decidePlan('REQUEST_PLAN_REVISION', 1, '')).status).toBe(400)
    expect((await decidePlan('REQUEST_PLAN_REVISION', 1, 'حدد العينة ومعايير التحليل')).status).toBe(200)
    expect((await decidePlan('REQUEST_PLAN_REVISION', 1, 'حدد العينة ومعايير التحليل')).status).toBe(200)
    expect(await db.notificationOutbox.count({where:{idempotencyKey:{startsWith:'thesis-plan-decision:'+thesisId+':'}}})).toBe(1)
    actor = learner
    expect((await submit(secondText, 0)).status).toBe(409)
    const next = await submit(secondText, 1)
    expect(next.status).toBe(200)
    expect((await next.json()).thesis.planVersion).toBe(2)
    actor = admin
    expect((await decidePlan('APPROVE_PLAN', 1)).status).toBe(409)
    expect((await decidePlan('APPROVE_PLAN', 2, 'تمت مراجعة العينة والمنهج')).status).toBe(200)
    const revisions = await db.thesisPlanRevision.findMany({ where: { thesisId }, orderBy: { version: 'asc' } })
    expect(revisions).toHaveLength(2)
    expect(revisions[0]).toMatchObject({ version: 1, abstract: firstText, authorId: learner.id, origin: 'SUBMITTED' })
    expect(revisions[1]).toMatchObject({ version: 2, abstract: secondText, authorId: learner.id, origin: 'SUBMITTED' })
    const notes = await db.thesisReviewNote.findMany({ where: { thesisId, stage: 'PLAN' }, orderBy: { planVersion: 'asc' } })
    expect(notes).toHaveLength(2)
    expect(notes[0]).toMatchObject({ planVersion: 1, action: 'REQUEST_PLAN_REVISION', authorId: admin.id })
    expect(notes[1]).toMatchObject({ planVersion: 2, action: 'APPROVE_PLAN', authorId: admin.id })
    await db.thesisReviewNote.create({ data: { thesisId, stage: 'PLAN', planVersion: 2, action: 'GENERAL', note: 'ملاحظة داخلية', visibleToStudent: false } })
    actor = learner
    const mine = await (await history()).json()
    expect(mine.total).toBe(2)
    expect(mine.revisions[0].decisions).toHaveLength(1)
    expect(mine.revisions[1].abstract).toBe(firstText)
    actor = supervisor
    expect((await (await history()).json()).revisions[0].decisions).toHaveLength(2)
    actor = outsider
    expect((await history()).status).toBe(404)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).toMatchObject({ status: 'PLAN_APPROVED', planVersion: 2, abstract: secondText, fileVersion: 0 })
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    if (thesisId) {
      await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-plan-decision:' + thesisId + ':' } } })
      await db.auditLog.deleteMany({ where: { entityId: thesisId } })
      await db.thesisSubmission.deleteMany({ where: { id: thesisId } })
    }
    await db.thesisTopicRequest.deleteMany({ where: { admissionId: id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: learner.id } })
  }
})


const { GET: listDrafts, PATCH: reviewDraft } = await import('@/app/api/thesis/drafts/route')
const { POST: uploadDraftChunk } = await import('@/app/api/thesis/drafts/upload-chunk/route')

pgTest('draft uploads and reviews are independently scoped, versioned and leave the official research unchanged', async () => {
  const id = prefix + '-drafts'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب المسودات' }
  await db.user.create({ data: { ...learner, email: learner.id + '@example.test', password: 'fixture' } })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج المسودات', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id, programId: id,
    program: 'برنامج المسودات', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER', email: learner.id + '@example.test', status: 'THESIS' } })
  await db.thesisSubmission.create({ data: { id, admissionId: id, userId: learner.id, title: 'أثر الرقمنة على الأداء المؤسسي',
    abstract: 'خطة البحث المعتمدة', status: 'PLAN_APPROVED', planVersion: 1, fileVersion: 1,
    fileStorageKey: 'thesis/' + id + '-official.pdf', fileName: 'official.pdf', extractionStatus: 'READY',
    digest: { problem: 'التقرير النهائي' }, supervisorReadyVersion: 1,
  } })
  await db.thesisChunk.create({ data: { thesisId: id, index: 0, text: 'نص الملف النهائي' } })
  deadlineGateIds.add(id)
  const view = (page = 1) => listDrafts(new NextRequest('https://academy.test/api/thesis/drafts?thesisId=' + id + '&page=' + page))
  function send(uploadId: string, opts: Record<string, string> = {}, content = '%PDF-draft') {
    const fd = new FormData()
    Object.entries({ thesisId: id, uploadId, total: '1', index: '0', planVersion: '1', titleRevision: '0',
      fileName: 'draft-fixture-' + uploadId + '.pdf', studentNote: 'ملاحظات المسودة', ...opts }).forEach(([k, v]) => fd.set(k, v))
    if (!opts.complete && !opts.cancel) fd.set('chunk', new File([content], 'draft.pdf', { type: 'application/pdf' }))
    return uploadDraftChunk(new NextRequest('https://academy.test/api/thesis/drafts/upload-chunk', { method: 'POST', body: fd }))
  }
  const reviewOne = (draftId: string, version = 1, status = 'NEEDS_REVISION') => reviewDraft(request({ thesisId: id, draftId, version, status, note: 'تحتاج المنهجية توضيح العينة وأدوات القياس' }))
  const original = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  try {
    actor = outsider
    expect((await view()).status).toBe(404)
    expect((await send('upload-draft-one')).status).toBe(403)
    actor = learner
    expect((await (await view()).json()).canUpload).toBe(true)
    expect((await send('upload-draft-one', { planVersion: '0' })).status).toBe(409)
    expect((await send('upload-draft-one', { total: '6' })).status).toBe(400)
    expect((await send('upload-draft-one', { complete: '1' })).status).toBe(400)
    expect((await send('upload-draft-one')).status).toBe(200)
    expect(await db.thesisDraft.count({ where: { thesisId: id } })).toBe(0)
    const completed = await send('upload-draft-one', { complete: '1' })
    expect(completed.status).toBe(200)
    const draft = (await completed.json()).draft
    expect(draft).toMatchObject({ version: 1, planVersion: 1, titleRevision: 0, status: 'PENDING' })
    expect((await (await send('upload-draft-one', { complete: '1' })).json()).draft.id).toBe(draft.id)
    expect(await db.thesisDraft.count({ where: { thesisId: id } })).toBe(1)
    const key = (await db.thesisDraft.findUniqueOrThrow({ where: { id: draft.id } })).storageKey
    expect(await canAccessStorageKeyWithClient(db, key, learner)).toBe(true)
    expect(await canAccessStorageKeyWithClient(db, key, supervisor)).toBe(true)
    expect(await canAccessStorageKeyWithClient(db, key, outsider)).toBe(false)
    expect((await reviewOne(draft.id)).status).toBe(403)
    actor = outsider
    expect((await reviewOne(draft.id)).status).toBe(404)
    actor = supervisor
    expect((await reviewOne(draft.id, 99)).status).toBe(409)
    expect((await reviewOne(draft.id)).status).toBe(200)
    expect((await reviewOne(draft.id, 1, 'REVIEWED')).status).toBe(409)
    actor = learner
    expect((await (await view()).json()).drafts[0]).toMatchObject({ status: 'NEEDS_REVISION', reviewerId: supervisor.id })
    expect((await send('upload-draft-two')).status).toBe(200)
    const second = await send('upload-draft-two', { complete: '1' })
    expect(second.status).toBe(200)
    const newer = (await second.json()).draft
    expect(newer.version).toBe(2)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(original)
    expect(await db.thesisChunk.count({ where: { thesisId: id, text: 'نص الملف النهائي' } })).toBe(1)
    expect(await db.thesisFileVersion.count({ where: { thesisId: id } })).toBe(0)
    expect(await db.thesisDraftChunk.count({ where: { thesisId: id } })).toBe(0)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'thesis-draft:' + draft.id + ':reviewed' } })).toBe(1)
    expect((await send('upload-draft-stale')).status).toBe(200)
    await db.thesisSubmission.update({ where: { id }, data: { planVersion: 2 } })
    expect((await send('upload-draft-stale', { complete: '1' })).status).toBe(409)
    const historical = await (await view()).json()
    expect(historical.drafts).toHaveLength(2)
    expect(historical.drafts.every((item: { current: boolean }) => !item.current)).toBe(true)
    actor = supervisor
    expect((await reviewOne(newer.id, 2)).status).toBe(409)
    actor = learner
    expect((await send('upload-draft-stale', { cancel: '1' })).status).toBe(200)
    await db.thesisSubmission.update({ where: { id }, data: { status: 'SCHEDULED' } })
    expect((await send('upload-draft-closed', { planVersion: '2' })).status).toBe(409)
    expect((await (await view()).json()).canUpload).toBe(false)
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    const drafts = await db.thesisDraft.findMany({ where: { thesisId: id }, select: { id: true } })
    for (const draft of drafts) await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'thesis-draft:' + draft.id + ':' } } })
    await db.auditLog.deleteMany({ where: { entityId: { in: drafts.map(draft => draft.id) } } })
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: learner.id } })
  }
})


const { GET: preparation, POST: questionAction } = await import('@/app/api/supervisor/thesis-preparation/route')
const { verifyScientificGroup, verifyPreparationQuestions, planScientificSourceGroups, scientificSourceInput, assembleScientificReport } = await import('@/lib/thesis-scientific-report')

test('scientific evidence uses actual source coordinates and rejects invented quotes or question references', () => {
  const text = 'تستخدم الدراسة المقابلات شبه المنظمة وتحليل النتائج'
  const quote = 'تستخدم الدراسة المقابلات'
  const source = { index: 7, text, pageStart: 12, pageEnd: 12 }
  const raw = fixtureScientificOutput(7, quote)
  const group = verifyScientificGroup(raw, [source])
  expect(group.executiveSummary.evidence).toEqual([{ chunkIndex: 7, quote, pageStart: 12, pageEnd: 12 }])
  expect(group.methodologySuitability).toMatchObject({ evidence: [], unmatchedEvidenceCount: 1 })
  const unsupported = verifyScientificGroup({ ...raw, readiness: { ...raw.readiness, evidence: [{ chunkIndex: 8, quote }] } }, [source])
  expect(unsupported.readiness.level).toBe('INSUFFICIENT_EVIDENCE')
  const docx = verifyScientificGroup(raw, [{ ...source, pageStart: null, pageEnd: null }])
  expect(docx.executiveSummary.evidence[0].pageStart).toBeNull()
  const report = assembleScientificReport({ fileVersion: 2, title: 'بحث', groups: [group],
    sourceCoverage: { unit: 'PDF_PAGES', total: 3, read: 2, missingPages: [3], complete: false } })
  expect(report.recommendation).toBe('INSUFFICIENT_EVIDENCE')
  expect(JSON.stringify(report)).not.toContain(privateMarker)
  const question = { question: 'كيف اخترت المقابلات في هذه الدراسة؟', focus: 'المنهجية', expectedDiscussion: privateMarker,
    evidence: [{ chunkIndex: 7, quote }] }
  const checked = verifyPreparationQuestions({ questions: [question, { ...question, evidence: [{ chunkIndex: 999, quote }] }] }, [source])
  expect(checked.questions).toHaveLength(1)
  expect(checked.discarded).toBe(1)
  expect(checked.questions[0].evidence[0].pageStart).toBe(12)
  const chunks = Array.from({ length: 19 }, (_, index) => ({ index, text: 'س'.repeat(3900) + 'نهاية-' + index, pageStart: index + 1, pageEnd: index + 1 }))
  const groups = planScientificSourceGroups(chunks)
  expect(groups.flatMap(item => item.indexes)).toEqual(chunks.map(item => item.index))
  expect(groups.map(item => scientificSourceInput(chunks.filter(c => item.indexes.includes(c.index)))).join('\n\n')).toBe(
    chunks.map(item => '# ' + item.index + '\n' + item.text).join('\n\n'))
})

pgTest('scientific report resumes durable checkpoints and keeps versioned committee preparation private', async () => {
  const id = prefix + '-scientific'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب التحليل العلمي' }
  const title = 'دراسة أثر المنهجية على النتائج'
  const source = 'تستخدم الدراسة المقابلات شبه المنظمة وتحليل النتائج'
  await db.user.create({ data: { ...learner, email: learner.id + '@example.test', password: 'fixture' } })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج التحليل العلمي', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id, programId: id,
    program: 'برنامج التحليل العلمي', fullName: learner.name, phone: '123', country: 'PS', education: 'MASTER', email: learner.id + '@example.test', status: 'THESIS' } })
  await db.thesisSubmission.create({ data: { id, admissionId: id, userId: learner.id, title, abstract: 'خطة البحث',
    status: 'SUBMITTED', fileStorageKey: 'thesis/' + id + '.pdf', fileName: 'research.pdf', fileVersion: 1,
    extractionStatus: 'ANALYZING', extractionTotalPages: 1, extractionPagesDone: 1, pageCount: 1,
    extractionCoverage: { fileVersion: 1, cursor: 1, blankPages: [], failures: [], synthesis: [] },
    chunks: { create: { index: 0, text: source, pageStart: 1, pageEnd: 1 } },
  } })
  deadlineGateIds.add(id)
  const view = (version?: number) => preparation(new NextRequest('https://academy.test/api/supervisor/thesis-preparation?thesisId=' + id + (version === undefined ? '' : '&fileVersion=' + version)))
  const act = (fields: object) => questionAction(request({ thesisId: id, fileVersion: 1, ...fields }))
  const question = { action: 'ADD', focus: 'النتائج', question: 'ما حدود الاستدلال من عينة الدراسة؟', expectedDiscussion: 'إجابة بشرية سرية ' + privateMarker }
  const synthesisBefore = synthesisInputs.length
  try {
    await processThesisStep(id)
    await processThesisStep(id)
    expect(synthesisInputs.length).toBe(synthesisBefore + 1)
    scientificUnavailable = true
    await expect(processThesisStep(id)).rejects.toThrow()
    scientificUnavailable = false
    const failed = await loadThesis(id)
    expect(failed.extractionStatus).toBe('FAILED')
    expect(failed.extractionError).not.toContain('private provider diagnostic')
    expect(await db.thesisAnalysisAttempt.count({ where: { thesisId: id, state: 'FAILED' } })).toBe(1)
    expect(await processThesisStep(id, true, admin.id, 99)).toEqual({ locked: true })
    const complete = await runToTerminal(id, true)
    expect(complete.extractionStatus).toBe('READY')
    expect(synthesisInputs.length).toBe(synthesisBefore + 1)
    expect(complete.digest).toMatchObject({ scientificReport: { fileVersion: 1, title, sourceCoverage: { unit: 'PDF_PAGES', total: 1, read: 1, complete: true },
      groups: [{ executiveSummary: { evidence: [{ chunkIndex: 0, pageStart: 1 }] }, methodologySuitability: { evidence: [], unmatchedEvidenceCount: 1 } }] } })
    expect(JSON.stringify(complete.digest)).not.toContain(privateMarker)
    expect(JSON.stringify(complete.extractionCoverage)).not.toContain(privateMarker)
    expect(reportInputs.at(-1)).toContain(source)
    expect(reportInputs.at(-1)).not.toContain(privateMarker)
    expect(privateInputs.at(-1)).toContain(source)
    expect(await db.thesisAnalysisAttempt.count({ where: { thesisId: id, trigger: 'RETRY', state: 'COMPLETED' } })).toBe(1)
    expect(await db.thesisPreparationQuestion.count({ where: { thesisId: id, origin: 'AI' } })).toBe(1)
    actor = learner
    expect((await view()).status).toBe(403)
    expect((await act(question)).status).toBe(403)
    const studentView = await studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + id))
    expect(studentView.status).toBe(200)
    const payload = await studentView.text()
    expect(payload).toContain('scientificReport')
    expect(payload).not.toContain(privateMarker)
    expect(payload).not.toContain('preparationQuestions')
    actor = outsider
    expect((await view()).status).toBe(404)
    expect((await act(question)).status).toBe(404)
    actor = supervisor
    const scoped = await (await view()).json()
    expect(scoped.progress).toMatchObject({ phase: 'READY', scientificGroupsDone: 1, questionGroupsDone: 1, discardedQuestions: 1, reportAvailable: true })
    expect(scoped.questions[0]).toMatchObject({ origin: 'AI', status: 'DRAFT', current: true, expectedDiscussion: privateMarker })
    expect(JSON.stringify(scoped.attempts)).not.toContain('token')
    expect((await act({ ...question, fileVersion: 99 })).status).toBe(409)
    const manual = await act(question)
    expect(manual.status).toBe(200)
    const manualId = (await manual.json()).id
    expect((await act({ action: 'REVIEW', questionId: manualId, status: 'APPROVED' })).status).toBe(200)
    expect((await act({ action: 'REVIEW', questionId: manualId, status: 'RETIRED', note: '' })).status).toBe(400)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'SUBMITTED', supervisorReadyVersion: null, writtenScore: null, resultScore: null })
    await db.thesisFileVersion.create({ data: { thesisId: id, version: 1, storageKey: complete.fileStorageKey!, fileName: 'research.pdf',
      extractionStatus: 'READY', digest: complete.digest as Prisma.InputJsonValue } })
    await db.thesisSubmission.update({ where: { id }, data: { fileVersion: 2, fileStorageKey: 'thesis/' + id + '-new.pdf',
      extractionStatus: 'UPLOADED', extractionCoverage: Prisma.DbNull, digest: Prisma.DbNull } })
    expect((await (await view()).json()).questions).toEqual([])
    const archive = await (await view(1)).json()
    expect(archive.questions).toHaveLength(2)
    expect(archive.questions.every((item: { current: boolean }) => !item.current)).toBe(true)
    expect(archive.canEdit).toBe(false)
    expect(archive.attemptCount).toBeGreaterThan(0)
    expect((await act({ action: 'REVIEW', questionId: manualId, status: 'RETIRED', note: 'استبعاد بسبب تغير النسخة' })).status).toBe(409)
  } finally {
    actor = student
    scientificUnavailable = false
    deadlineGateIds.delete(id)
    const questions = await db.thesisPreparationQuestion.findMany({ where: { thesisId: id }, select: { id: true } })
    await db.auditLog.deleteMany({ where: { entityId: { in: questions.map(item => item.id) } } })
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: id } } })
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: learner.id } })
  }
})

pgTest('failure of optional AI question generation does not prevent the completed report or human questions', async () => {
  const thesis = await fixture('-questions-unavailable')
  privateQuestionUnavailable = true
  try {
    const report = await runToTerminal(thesis.id)
    expect(report.extractionStatus).toBe('READY')
    expect(report.digest).toMatchObject({ scientificReport: { fileVersion: 1 } })
    expect(report.extractionCoverage).toMatchObject({ questionGroups: [{ status: 'UNAVAILABLE', accepted: 0 }] })
    expect(await db.thesisPreparationQuestion.count({ where: { thesisId: thesis.id } })).toBe(0)
    actor = supervisor
    const added = await questionAction(request({ thesisId: thesis.id, fileVersion: 1, action: 'ADD',
      question: 'ما حدود تطبيق منهجية البحث على مجتمع الدراسة؟', focus: 'المنهجية' }))
    expect(added.status).toBe(200)
    const questionId = (await added.json()).id
    expect(await db.thesisPreparationQuestion.findUniqueOrThrow({ where: { id: questionId } })).toMatchObject({ origin: 'HUMAN', status: 'DRAFT' })
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id } })).toMatchObject({ extractionStatus: 'READY', supervisorReadyVersion: null, resultScore: null })
    await db.auditLog.deleteMany({ where: { entityId: questionId } })
  } finally { actor = student; privateQuestionUnavailable = false }
})


const { GET: supervisionWorkspace, POST: supervisionAction } = await import('@/app/api/thesis/supervision/route')

pgTest('research workspace separates delegated plan decisions, private recommendations and AI-only human reviewer access', async () => {
  const id = prefix + '-human-review'
  const learner = { id: id + '-student', role: 'STUDENT', name: 'طالب الإشراف البحثي' }
  const title = 'تقييم منهجية البحث ومراجعة النتائج'
  const key = 'thesis/' + id + '.pdf'
  const secret = 'INTERNAL_RESEARCH_' + id
  const confidentialScoreNote = 'WRITTEN_RECOMMENDATION_' + id
  const reason = 'تعيين ومراجعة علمية مستقلة وفق الصلاحيات'
  await db.user.create({ data: { ...learner, email: learner.id + '@example.test', password: 'fixture' } })
  await db.program.create({ data: { id, slug: id, titleAr: 'برنامج الإشراف البحثي', category: 'MASTERS', description: 'اختبار' } })
  await db.enrollment.create({ data: { id, userId: learner.id, programId: id, status: 'ACTIVE' } })
  await db.admissionApplication.create({ data: { id, reference: id, userId: learner.id, supervisorId: supervisor.id, supervisionMode: 'HYBRID',
    supervisorAt: new Date(Date.now() - 60_000), programId: id, program: 'برنامج الإشراف البحثي', fullName: learner.name, phone: '123',
    country: 'PS', education: 'MASTER', email: learner.id + '@example.test', status: 'THESIS' } })
  await db.thesisSubmission.create({ data: { id, admissionId: id, userId: learner.id, title, abstract: 'خطة مراجعة منهجية البحث والنتائج',
    status: 'PLAN_SUBMITTED', planVersion: 1 } })
  await db.thesisPlanRevision.create({ data: { thesisId: id, version: 1, title, abstract: 'خطة مراجعة منهجية البحث والنتائج', origin: 'SUBMITTED', authorId: learner.id } })
  deadlineGateIds.add(id)
  const view = () => supervisionWorkspace(new NextRequest('https://academy.test/api/thesis/supervision?thesisId=' + id))
  const queue = () => supervisionWorkspace(new NextRequest('https://academy.test/api/thesis/supervision?page=1'))
  const act = async (fields: { action: string; [key: string]: unknown }) => {
    const scopeRevision = actor === admin && ['ASSIGN_REVIEWER','REVOKE_REVIEWER','GRANT_PLAN','REVOKE_PLAN'].includes(fields.action)
      ? (await (await view()).json()).scopeRevision : undefined
    return supervisionAction(request({ thesisId: id, planVersion: 1, fileVersion: 0, note: reason, scopeRevision, ...fields }))
  }
  try {
    actor = outsider
    expect((await view()).status).toBe(404)
    expect((await act({ action: 'MESSAGE' })).status).toBe(404)
    actor = supervisor
    expect((await act({ action: 'APPROVE_PLAN' })).status).toBe(403)
    expect((await act({ action: 'GRANT_PLAN' })).status).toBe(403)
    actor = admin
    const oldScope = (await (await view()).json()).scopeRevision
    expect((await act({ action: 'GRANT_PLAN', planVersion: 99 })).status).toBe(409)
    expect((await act({ action: 'GRANT_PLAN', scopeRevision: undefined })).status).toBe(409)
    await db.admissionApplication.update({ where: { id }, data: { supervisorAt: new Date() } })
    expect((await act({ action: 'GRANT_PLAN', scopeRevision: oldScope })).status).toBe(409)
    expect((await act({ action: 'GRANT_PLAN' })).status).toBe(200)
    expect((await act({ action: 'REVOKE_PLAN', scopeRevision: oldScope })).status).toBe(409)
    actor = supervisor
    expect((await (await view()).json()).canPlan).toBe(true)
    expect((await act({ action: 'APPROVE_PLAN', planVersion: 99 })).status).toBe(409)
    expect((await act({ action: 'APPROVE_PLAN' })).status).toBe(200)
    expect(await db.thesisReviewNote.findFirst({ where: { thesisId: id, action: 'APPROVE_PLAN' } })).toMatchObject({ authorId: supervisor.id, planVersion: 1 })
    expect((await act({ action: 'INTERNAL_NOTE', note: secret })).status).toBe(200)
    actor = learner
    expect((await act({ action: 'MESSAGE', note: 'أحتاج مراجعة المنهجية مع المشرف' })).status).toBe(200)
    expect((await act({ action: 'INTERNAL_NOTE', note: secret })).status).toBe(403)
    expect(await (await view()).text()).not.toContain(secret)
    actor = admin
    await db.enrollment.update({ where: { id }, data: { status: 'COMPLETED' } })
    expect(await (await view()).json()).toMatchObject({ canDelegate: false, canAssign: false, canMessage: false, canPlan: false, hasPlanGrant: true })
    actor = supervisor
    expect((await (await view()).json()).canMessage).toBe(false)
    expect((await act({ action: 'MESSAGE' })).status).toBe(409)
    await db.enrollment.update({ where: { id }, data: { status: 'ACTIVE' } })
    actor = admin
    expect((await act({ action: 'REVOKE_PLAN' })).status).toBe(200)
    actor = supervisor
    expect((await act({ action: 'REQUEST_PLAN_REVISION' })).status).toBe(403)
    // AI-only supervision does not turn into ordinary human supervision.
    await db.admissionApplication.update({ where: { id }, data: { supervisionMode: 'AI', supervisorId: null, supervisorAt: new Date() } })
    await db.thesisSubmission.update({ where: { id }, data: { status: 'SUBMITTED', fileVersion: 1, fileStorageKey: key, fileName: 'research.pdf',
      extractionStatus: 'READY', digest: { problem: 'التقرير العلمي' } } })
    actor = supervisor
    expect((await view()).status).toBe(404)
    expect(await canAccessStorageKeyWithClient(db, key, supervisor)).toBe(false)
    actor = admin
    expect((await act({ action: 'ASSIGN_REVIEWER', fileVersion: 1, reviewerId: learner.id })).status).toBe(409)
    expect((await act({ action: 'ASSIGN_REVIEWER', fileVersion: 1, reviewerId: outsider.id })).status).toBe(200)
    expect(await db.admissionApplication.findUniqueOrThrow({ where: { id } })).toMatchObject({ supervisorId: null, supervisionMode: 'AI' })
    actor = outsider
    expect((await (await queue()).json()).assignments.map((row: { id: string }) => row.id)).toContain(id)
    expect(await canAccessStorageKeyWithClient(db, key, outsider)).toBe(true)
    expect((await planHistory(new NextRequest('https://academy.test/api/thesis/plan-history?thesisId=' + id))).status).toBe(200)
    expect((await preparation(new NextRequest('https://academy.test/api/supervisor/thesis-preparation?thesisId=' + id))).status).toBe(200)
    const scoped = await (await view()).json()
    expect(scoped.staffResearch).toMatchObject({ id, fileVersion: 1, downloadUrl: '/api/files/' + key })
    expect(scoped.canPlan).toBe(false)
    expect(scoped.canRecommend).toBe(true)
    expect(scoped.canPropose).toBe(false)
    expect(JSON.stringify(scoped)).toContain(secret)
    expect((await act({ action: 'WRITTEN_RECOMMENDATION', fileVersion: 99, score: 87, recommendation: 'READY' })).status).toBe(409)
    expect((await act({ action: 'WRITTEN_RECOMMENDATION', fileVersion: 1, score: 101, recommendation: 'READY' })).status).toBe(400)
    const before = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    expect((await act({ action: 'WRITTEN_RECOMMENDATION', fileVersion: 1, score: 87, recommendation: 'READY', note: confidentialScoreNote })).status).toBe(200)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(before)
    expect((await act({ action: 'DEFENSE_PROPOSAL', fileVersion: 1, date: new Date(Date.now() + 86400000).toISOString(), mode: 'ZOOM', committee: ['عضو اللجنة'] })).status).toBe(400)
    expect((await review(request({ id, action: 'READY', fileVersion: 1 }))).status).toBe(200)
    const ready = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    expect((await act({ action: 'DEFENSE_PROPOSAL', fileVersion: 1, date: new Date(Date.now() + 86400000).toISOString(), mode: 'ZOOM', committee: ['عضو اللجنة'] })).status).toBe(200)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(ready)
    expect(ready).toMatchObject({ status: 'SUBMITTED', writtenScore: null, resultScore: null, defenseDate: null, supervisorReadyVersion: 1 })
    expect(await db.thesisSupervisionEntry.count({ where: { thesisId: id, visibleToStudent: false } })).toBe(3)
    actor = learner
    const publicView = await (await view()).json()
    expect(publicView.entries).toHaveLength(1)
    expect(publicView.staffResearch).toBeNull()
    expect(JSON.stringify(publicView)).not.toContain(secret)
    expect(JSON.stringify(publicView)).not.toContain(confidentialScoreNote)
    expect((await act({ action: 'WRITTEN_RECOMMENDATION', fileVersion: 1, score: 50, recommendation: 'READY' })).status).toBe(403)
    actor = admin
    expect((await act({ action: 'REVOKE_REVIEWER', fileVersion: 1 })).status).toBe(200)
    actor = outsider
    expect((await view()).status).toBe(404)
    expect((await preparation(new NextRequest('https://academy.test/api/supervisor/thesis-preparation?thesisId=' + id))).status).toBe(404)
    expect(await canAccessStorageKeyWithClient(db, key, outsider)).toBe(false)
    expect((await (await queue()).json()).assignments.map((row: { id: string }) => row.id)).not.toContain(id)
    actor = admin
    expect((await act({ action: 'ASSIGN_REVIEWER', fileVersion: 1, reviewerId: outsider.id })).status).toBe(200)
    await db.admissionApplication.update({ where: { id }, data: { supervisorAt: new Date(Date.now() + 1000) } })
    actor = outsider
    expect((await view()).status).toBe(404)
    expect(await canAccessStorageKeyWithClient(db, key, outsider)).toBe(false)
    expect(await db.auditLog.count({ where: { entityId: id, action: { in: ['THESIS_ASSIGN_REVIEWER','THESIS_REVOKE_REVIEWER','THESIS_GRANT_PLAN','THESIS_REVOKE_PLAN'] } } })).toBe(5)
  } finally {
    actor = student
    deadlineGateIds.delete(id)
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: id } } })
    await db.auditLog.deleteMany({ where: { entityId: id } })
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.enrollment.deleteMany({ where: { id } })
    await db.admissionApplication.deleteMany({ where: { id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: learner.id } })
  }
})


pgTest('adopt only verified untouched legacy future appointments without new fees, inferred members or historical rewrites', async () => {
  const { POST: legacyDefense } = await import('@/app/api/defense/route')
  const { id } = await fixture('-legacy-adopt')
  const previous = await db.admissionApplication.findUniqueOrThrow({ where: { id: prefix }, select: { status: true } })
  const enrollmentId = prefix + '-legacy-adopt-enrollment'
  try {
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'SCHEDULED' } })
    await db.enrollment.create({ data: { id: enrollmentId, userId: student.id, programId: prefix, status: 'ACTIVE' } })
    await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', extractionStatus: 'READY', supervisorReadyVersion: 1, defenseDate: new Date(Date.now() + 86400000),
      defenseMode: 'ZOOM', defenseMeetingUrl: 'https://zoom.us/pricing', committee: 'اسم تاريخي لا يثبت هوية الحساب',
    } })
    const preview = () => defenseSessions(new NextRequest('https://academy.test/api/defense/sessions?thesisId=' + id))
    actor = student
    expect((await preview()).status).toBe(404)
    expect((await legacyDefense(request({ thesisId: id, action: 'save-recording', dataUrl: 'data:video/webm;base64,AAAA' }))).status).toBe(409)
    actor = admin
    const invalid = (await (await preview()).json()).legacyAdoption
    expect(invalid.eligible).toBe(false)
    expect((await configureDefenseCommittee(request({ action: 'ADOPT_LEGACY_APPOINTMENT', thesisId: id, revision: invalid.revision, confirmed: true, reason: 'محاولة اختبار رابط غير صالح' }))).status).toBe(409)
    expect(await db.defenseSession.count({ where: { thesisId: id } })).toBe(0)
    const correctLink = () => decide(request({ id, action: 'SET_DEFENSE_MEETING_URL', defenseMeetingUrl: 'https://zoom.us/j/12345678901' }))
    const auditCount = () => db.auditLog.count({ where: { entityId: id, action: 'CHANGE_DEFENSE_MEETING_LINK' } })
    const noticeCount = () => db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'defense-link:' + id + ':' } } })
    await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'COMPLETED', finalScore: 80 } })
    expect((await correctLink()).status).toBe(409)
    await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'ACTIVE', finalScore: null } })
    await db.thesisSubmission.update({ where: { id }, data: { status: 'RESULT_APPROVED', resultScore: 80 } })
    expect((await correctLink()).status).toBe(409)
    expect(await auditCount()).toBe(0)
    expect(await noticeCount()).toBe(0)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).defenseMeetingUrl).toBe('https://zoom.us/pricing')
    await db.thesisSubmission.update({ where: { id }, data: { status: 'SCHEDULED', resultScore: null } })
    expect((await correctLink()).status).toBe(200)
    expect(await auditCount()).toBe(1)
    expect(await noticeCount()).toBe(1)
    const original = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    const check = (await (await preview()).json()).legacyAdoption
    expect(check.eligible).toBe(true)
    const body = { action: 'ADOPT_LEGACY_APPOINTMENT', thesisId: id, revision: check.revision, confirmed: true, reason: 'تم التحقق من الموعد والنسخة والتسجيل' }
    actor = supervisor
    expect((await configureDefenseCommittee(request(body))).status).toBe(403)
    actor = admin
    const marker = await db.defenseMessage.create({ data: { thesisId: id, role: 'SYSTEM', content: 'سجل سابق' } })
    expect((await configureDefenseCommittee(request(body))).status).toBe(409)
    expect((await (await preview()).json()).legacyAdoption.eligible).toBe(false)
    await db.defenseMessage.delete({ where: { id: marker.id } }) // isolated fixture only
    await db.thesisSubmission.update({ where: { id }, data: { agentMember: 'وكيل قديم' } })
    expect((await (await preview()).json()).legacyAdoption.eligible).toBe(false)
    await db.thesisSubmission.update({ where: { id }, data: { agentMember: null } })
    const next = (await (await preview()).json()).legacyAdoption
    expect(next.eligible).toBe(true)
    expect((await configureDefenseCommittee(request({ ...body, revision: check.revision }))).status).toBe(409)
    const adopted = await configureDefenseCommittee(request({ ...body, revision: next.revision }))
    expect(adopted.status).toBe(200)
    const sessionId = (await adopted.json()).sessionId
    const session = await db.defenseSession.findUniqueOrThrow({ where: { id: sessionId } })
    expect(session).toMatchObject({ thesisId: id, admissionId: prefix, attempt: 1, fileVersion: 1, state: 'SCHEDULED',
      scheduledAt: original.defenseDate, feeTransactionId: null, chairUserId: null, committeeRevision: 0, mode: 'ZOOM' })
    expect(await db.defenseCommitteeMember.count({ where: { sessionId } })).toBe(0)
    expect(await db.revenueShareTransaction.count({ where: { defenseThesisId: id } })).toBe(0)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({ defenseDate: original.defenseDate, committee: original.committee, resultScore: null, passed: null })
    expect((await configureDefenseCommittee(request({ ...body, revision: next.revision }))).status).toBe(409)
    expect(await db.defenseSession.count({ where: { thesisId: id } })).toBe(1)
    expect(await db.auditLog.count({ where: { entityId: sessionId, action: 'ADOPT_LEGACY_DEFENSE_APPOINTMENT' } })).toBe(1)
    actor = student
    expect((await legacyDefense(request({ thesisId: id, action: 'start' }))).status).toBe(409)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
    await db.enrollment.deleteMany({ where: { id: enrollmentId } })
    await db.admissionApplication.update({ where: { id: prefix }, data: previous })
  }
})

pgTest('historical messages stay read-only, cannot be erased at legacy start, and are never attributed to a managed attempt', async () => {
  const { POST: legacyDefense } = await import('@/app/api/defense/route')
  const { createScheduledDefenseSession } = await import('@/lib/defense-sessions')
  const { id } = await fixture('-legacy-evidence')
  try {
    const scheduled = await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', extractionStatus: 'READY', defenseDate: new Date(), defenseStatus: null,
      defenseMinutes: 'محضر تاريخي لا يُستبدل', committee: 'اسم قديم غير مرتبط بحساب',
    } })
    const marker = 'LEGACY_EVIDENCE_' + prefix
    const historical = await db.defenseMessage.create({ data: { thesisId: id, role: 'STUDENT', content: marker, score: 7 } })
    const getEvidence = () => defenseSessions(new NextRequest('https://academy.test/api/defense/sessions?' + new URLSearchParams({ thesisId: id, legacy: '1' })))
    actor = student
    expect((await getEvidence()).status).toBe(404)
    const blocked = await legacyDefense(request({ thesisId: id, action: 'start' }))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('HUMAN_DEFENSE_REQUIRED')
    actor = supervisor
    expect((await getEvidence()).status).toBe(404)
    actor = admin
    const original = await (await getEvidence()).json()
    expect(original.metadata.defenseMinutes).toBe(scheduled.defenseMinutes)
    expect(original.messages).toHaveLength(1)
    expect(original.messages[0]).toMatchObject({ id: historical.id, content: marker, score: 7 })
    expect(original.hasManaged).toBe(false)
    await db.$transaction(tx => createScheduledDefenseSession(tx, scheduled, admin.id))
    const separated = await (await getEvidence()).json()
    expect(separated.hasManaged).toBe(true)
    expect(separated.metadata).toBeNull()
    expect(separated.messages[0].id).toBe(historical.id)
    expect(await db.defenseMessage.count({ where: { thesisId: id } })).toBe(1)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
  }
})

pgTest('legacy independent AI examiner cannot start, score, interrupt or finish an official defense', async () => {
  const { POST: legacyDefense } = await import('@/app/api/defense/route')
  const { id } = await fixture('-legacy-human-only')
  const key = `thesis:${id}:legacy-defense-completion`
  const originalSummarize = summarize
  let providerCalls = 0
  try {
    actor = student
    await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', extractionStatus: 'READY', defenseDate: new Date(), defenseStatus: null,
    } })
    summarize = async () => { providerCalls++; throw new Error('Independent defense provider must not be called') }
    legacyDefenseEvaluation = async () => { providerCalls++; throw new Error('Independent evaluation must not be called') }
    const act = (action: string) => legacyDefense(request({
      thesisId: id, action, text: 'إجابة اختبار', userText: 'تفريغ تجريبي', aiText: 'مداخلة تجريبية',
    }))
    const fresh = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    const start = await act('start')
    expect(start.status).toBe(409)
    expect((await start.json()).code).toBe('HUMAN_DEFENSE_REQUIRED')
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(fresh)

    // A session with historical AI evidence is not restarted or overwritten.
    await db.thesisSubmission.update({ where: { id }, data: { defenseStatus: 'IN_PROGRESS' } })
    await db.defenseMessage.createMany({ data: [
      { thesisId: id, role: 'AI_EXPERT', content: 'سؤال تاريخي محفوظ' },
      { thesisId: id, role: 'STUDENT', content: 'إجابة تاريخية محفوظة', score: 7 },
    ] })
    const before = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    const messages = await db.defenseMessage.findMany({ where: { thesisId: id }, orderBy: { id: 'asc' } })
    for (const action of ['start', 'answer', 'end', 'transcript', 'ai-note', 'live-turn']) {
      const res = await act(action)
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('HUMAN_DEFENSE_REQUIRED')
    }
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(before)
    expect(await db.defenseMessage.findMany({ where: { thesisId: id }, orderBy: { id: 'asc' } })).toEqual(messages)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: key } })).toBe(0)
    expect(providerCalls).toBe(0)
  } finally {
    summarize = originalSummarize
    legacyDefenseEvaluation = null
    actor = admin
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: key } })
    await db.thesisSubmission.deleteMany({ where: { id } })
  }
})

pgTest('historical committee review preserves archived AI evidence and ungraded results against stale clients', async () => {
  const { POST: legacyDefense } = await import('@/app/api/defense/route')
  const { id } = await fixture('-legacy-review-guard')
  try {
    actor = student
    const before = await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', defenseDate: new Date(), defenseStatus: 'NEEDS_REVIEW',
      aiScore: null, resultScore: null, defenseMinutes: 'محضر اللجنة التاريخي',
    } })
    const message = await db.defenseMessage.create({ data: { thesisId: id, role: 'STUDENT', content: 'إجابة تاريخية غير مقيمة' } })
    const notices = await db.notificationOutbox.count({ where: { idempotencyKey: { contains: id } } })
    for (const action of ['answer', 'end']) {
      const response = await legacyDefense(request({ thesisId: id, action, text: 'محاولة تعديل قديمة' }))
      expect(response.status).toBe(409)
      expect((await response.json()).code).toBe('HUMAN_DEFENSE_REQUIRED')
    }
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(before)
    expect(await db.defenseMessage.findMany({ where: { thesisId: id } })).toEqual([message])
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { contains: id } } })).toBe(notices)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
  }
})

pgTest('old student endpoints cannot finish a managed attempt or overwrite its recordings', async () => {
  const { POST: legacyDefense } = await import('@/app/api/defense/route')
  const { createScheduledDefenseSession } = await import('@/lib/defense-sessions')
  const { id } = await fixture('-managed-legacy-write-guard')
  try {
    const scheduled = await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', extractionStatus: 'READY', supervisorReadyVersion: 1,
      defenseDate: new Date(), defenseMode: 'ACADEMY', defenseStatus: 'IN_PROGRESS',
    } })
    const created = await db.$transaction(tx => createScheduledDefenseSession(tx, scheduled, admin.id))
    const session = await db.defenseSession.update({ where: { id: created.id }, data: {
      state: 'IN_PROGRESS', startedAt: new Date(), lifecycleRevision: 1,
    } })
    const thesisBefore = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
    actor = student
    for (const action of ['end', 'save-recording']) {
      const response = await legacyDefense(request({ thesisId: id, action, dataUrl: 'data:video/webm;base64,AAAA' }))
      expect(response.status).toBe(409)
      expect((await response.json()).code).toBe('MANAGED_DEFENSE')
    }
    expect(await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).toEqual(session)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toEqual(thesisBefore)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id } })).toBe(0)
    expect(await db.defenseMessage.count({ where: { thesisId: id } })).toBe(0)
  } finally {
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
  }
})

pgTest('initial scheduling and legacy results cannot reopen certified or unlinked research', async () => {
  actor = admin
  const key = prefix + '-closed-award-guard'
  const oldAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { id: prefix }, select: { status: true } })
  const initial = await fixture('-closed-award-schedule')
  const legacy = await fixture('-closed-award-result')
  const unlinked = await fixture('-unlinked-schedule')
  const schedule = { action: 'SCHEDULE', fileVersion: 1, defenseDate: new Date(Date.now() + 86400000).toISOString(),
    committee: '["لجنة"]', defenseMode: 'ACADEMY' }
  const result = { id: legacy.id, action: 'RESULT', fileVersion: 1, writtenScore: 80, resultScore: 90,
    passed: true, defenseAttendance: 'اللجنة', defenseMinutes: 'محضر سابق' }
  try {
    await db.thesisSubmission.updateMany({ where: { id: { in: [initial.id, unlinked.id] } }, data: { extractionStatus: 'READY', supervisorReadyVersion: 1 } })
    await db.thesisSubmission.update({ where: { id: unlinked.id }, data: { admissionId: null } })
    await db.thesisSubmission.update({ where: { id: legacy.id }, data: { status: 'SCHEDULED', defenseMinutes: 'محضر سابق' } })
    const oldInitial = await db.thesisSubmission.findUniqueOrThrow({ where: { id: initial.id } })
    const oldLegacy = await db.thesisSubmission.findUniqueOrThrow({ where: { id: legacy.id } })
    const oldUnlinked = await db.thesisSubmission.findUniqueOrThrow({ where: { id: unlinked.id } })
    const noticesBefore = await db.notificationOutbox.count()
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'CERTIFIED' } })
    const enrollment = await db.enrollment.create({ data: { id: key, userId: student.id, programId: prefix,
      status: 'COMPLETED', certificateNo: key, finalScore: 83 } })
    const certificate = await db.certificate.create({ data: { serial: key, qrToken: key + '-qr', type: 'PROGRAM_COMPLETION',
      holderName: student.name, program: 'برنامج', grade: '83%', userId: student.id, admissionId: prefix, enrollmentId: enrollment.id, legacy: true } })
    const certified = await db.admissionApplication.findUniqueOrThrow({ where: { id: prefix } })
    expect((await decide(request({ ...schedule, id: initial.id }))).status).toBe(409)
    expect((await decide(request(result))).status).toBe(409)
    expect(await db.admissionApplication.findUniqueOrThrow({ where: { id: prefix } })).toEqual(certified)
    expect(await db.enrollment.findUniqueOrThrow({ where: { id: key } })).toEqual(enrollment)
    expect(await db.certificate.findUniqueOrThrow({ where: { id: certificate.id } })).toEqual(certificate)
    // Even inconsistent legacy state must not override the linked award.
    await db.enrollment.update({ where: { id: key }, data: { status: 'ACTIVE', finalScore: null, certificateNo: null } })
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'THESIS' } })
    expect((await decide(request({ ...schedule, id: initial.id }))).status).toBe(409)
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'SCHEDULED' } })
    expect((await decide(request(result))).status).toBe(409)
    expect(await db.certificate.findUniqueOrThrow({ where: { id: certificate.id } })).toEqual(certificate)
    await db.certificate.delete({ where: { id: certificate.id } }) // disposable fixture only
    await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'THESIS' } })
    expect((await decide(request({ ...schedule, id: unlinked.id }))).status).toBe(409)
    expect((await decide(request({ ...schedule, id: initial.id, defenseDate: new Date(Date.now() - 86400000).toISOString() }))).status).toBe(400)
    await db.enrollment.delete({ where: { id: key } })
    expect((await decide(request({ ...schedule, id: initial.id }))).status).toBe(409)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: initial.id } })).toEqual(oldInitial)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(oldLegacy)
    expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: unlinked.id } })).toEqual(oldUnlinked)
    expect(await db.defenseSession.count({ where: { thesisId: { in: [initial.id, legacy.id, unlinked.id] } } })).toBe(0)
    expect(await db.revenueShareTransaction.count({ where: { defenseThesisId: { in: [initial.id, legacy.id, unlinked.id] } } })).toBe(0)
    expect(await db.notificationOutbox.count()).toBe(noticesBefore)
  } finally {
    await db.certificate.deleteMany({ where: { serial: key } })
    await db.enrollment.deleteMany({ where: { id: key } })
    await db.thesisSubmission.deleteMany({ where: { id: { in: [initial.id, legacy.id, unlinked.id] } } })
    await db.admissionApplication.update({ where: { id: prefix }, data: oldAdmission })
  }
})

pgTest('legacy minutes survive result approval and stale edits cannot replace the full record', async () => {
  actor = admin
  const { id } = await fixture('-legacy-minutes')
  await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'SCHEDULED' } })
  const enrollment = await db.enrollment.create({ data: { id: prefix + '-legacy-minutes-enrollment', userId: student.id, programId: prefix, status: 'ACTIVE' } })
  try {
  const original = 'محضر اللجنة '.repeat(1300)
  await db.thesisSubmission.update({ where: { id }, data: { status: 'SCHEDULED', defenseMinutes: original } })
  const result = { id, action: 'RESULT', fileVersion: 1, writtenScore: 70, resultScore: 75, passed: false, defenseAttendance: 'اللجنة' }
  const list = await (await listTheses(new NextRequest('https://academy.test/api/admin/thesis'))).json()
  const preview = list.theses.find((row: { id: string }) => row.id === id).defenseMinutes
  expect(preview).not.toBe(original)
  expect((await decide(request({ ...result, defenseMinutes: preview }))).status).toBe(409)
  const full = await (await listTheses(new NextRequest('https://academy.test/api/admin/thesis?minutesFor=' + id))).json()
  expect(full.defenseMinutes).toBe(original)
  expect((await decide(request({ ...result, previousMinutes: 'outdated', defenseMinutes: 'changed' }))).status).toBe(409)
  expect((await decide(request({ ...result, previousMinutes: full.defenseMinutes, defenseMinutes: full.defenseMinutes }))).status).toBe(200)
  expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).toMatchObject({
    defenseMinutes: original, writtenScore: 70, writtenScoreCommitteeRecorded: true,
  })
  } finally { await db.enrollment.delete({ where: { id: enrollment.id } }) }
})

pgTest('scheduling pays only the explicitly selected approved agency and rolls back an invalid selection', async () => {
  actor = admin
  const { id } = await fixture('-agency')
  await db.admissionApplication.update({ where: { id: prefix }, data: { status: 'THESIS' } })
  const enrollment = await db.enrollment.create({ data: { id: prefix + '-agency-enrollment', userId: student.id, programId: prefix, status: 'ACTIVE' } })
  const ids = ['first', 'selected', 'revoked'].map(suffix => prefix + '-agency-' + suffix)
  await db.agentApplication.createMany({ data: ids.map((agencyId, i) => ({
    id: agencyId, orgName: agencyId, repName: 'مندوب', email: 'agency@example.test', phone: '123',
    country: 'PS', status: i === 2 ? 'REVOKED' : 'APPROVED', committeeFee: i === 1 ? 77 : 90,
  })) })
  try {
    await db.thesisSubmission.update({ where: { id }, data: { extractionStatus: 'READY', supervisorReadyVersion: 1 } })
    const schedule = { id, action: 'SCHEDULE', defenseDate: new Date(Date.now() + 5 * 60_000).toISOString(), fileVersion: 1,
      defenseMode: 'ACADEMY', committee: JSON.stringify(['لجنة']), agentMember: 'العضو الممثل' }
    const choices = await (await listTheses(new NextRequest('https://academy.test/api/admin/thesis?choices=agencies'))).json()
    const options = choices.agencies.map((agency: { id: string }) => agency.id)
    expect(options).toContain(ids[1])
    expect(options).not.toContain(ids[2])
    expect((await decide(request(schedule))).status).toBe(400)
    expect((await decide(request({ ...schedule, agencyId: ids[2] }))).status).toBe(409)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).status).toBe('SUBMITTED')
    expect((await decide(request({ ...schedule, agencyId: ids[1] }))).status).toBe(200)
    expect((await decide(request({ ...schedule, agencyId: ids[1] }))).status).toBe(409)
    expect(await db.revenueShareTransaction.findMany({ where: { agentId: { in: ids } }, select: { agentId: true, amount: true } }))
      .toEqual([{ agentId: ids[1], amount: 77 }])
    const { POST: changeSchedule, GET: scheduleHistory } = await import('@/app/api/defense/scheduling/route')
    const { createDefenseGuestInvite } = await import('@/lib/defense-invites')
    const { managedDefenseRoom } = await import('@/lib/managed-defense-room')
    const first = await db.defenseSession.findFirstOrThrow({ where: { thesisId: id } })
    const fee = await db.revenueShareTransaction.findUniqueOrThrow({ where: { defenseThesisId: id } })
    expect(first.feeTransactionId).toBe(fee.id)
    const configured = await db.defenseSession.update({ where: { id: first.id }, data: {
      chairUserId: supervisor.id, quorum: 1, configuredAt: new Date(), committeeRevision: 1,
      members: { create: { userId: supervisor.id, nameSnapshot: supervisor.name } },
    } })
    const guest = await createDefenseGuestInvite(db, { thesisId: id, sessionId: first.id, name: 'عضو خارجي', expiresAt: new Date(Date.now() + 3600000) })
    actor = student
    const peerId = prefix + '-reschedule-peer'
    expect((await managedDefenseRoom(id, student, { sessionId: first.id, action: 'join', peerId })).status).toBe(200)
    const postpone = { sessionId: first.id, requestId: prefix + '-postpone', action: 'POSTPONE', lifecycleRevision: 0,
      committeeRevision: configured.committeeRevision, reason: 'سبب إداري سري لا يرسل للطالب', confirmed: true }
    expect((await changeSchedule(request(postpone))).status).toBe(403)
    actor = admin
    const { POST: incidentReport } = await import('@/app/api/defense/attendance/route')
    const observed = await incidentReport(request({ sessionId:first.id,requestId:prefix+'-technical',kind:'TECHNICAL_INTERRUPTION',
      studentPresence:'PRESENT',memberIds:[supervisor.id],reason:'انقطاع تقني موثق أثناء الاتصال',confirmedObservation:true,
      committeeRevision:configured.committeeRevision,lifecycleRevision:0 }))
    expect(observed.status).toBe(200)
    const incidentId = (await observed.json()).id
    expect((await changeSchedule(request({ ...postpone,incidentId,incidentDisposition:'UNEXCUSED_ABSENCE' }))).status).toBe(409)
    Object.assign(postpone,{ incidentId,incidentDisposition:'TECHNICAL_INTERRUPTION' })
    expect((await changeSchedule(request({ ...postpone, lifecycleRevision: 99 }))).status).toBe(409)
    expect((await changeSchedule(request(postpone))).status).toBe(200)
    expect((await (await changeSchedule(request(postpone))).json()).duplicate).toBe(true)
    expect((await changeSchedule(request({ ...postpone, reason: 'سبب جديد مختلف عن القرار' }))).status).toBe(409)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: first.id } })).state).toBe('POSTPONED')
    expect(await db.defenseScheduleDecision.findUniqueOrThrow({ where:{ incidentId } })).toMatchObject({ incidentDisposition:'TECHNICAL_INTERRUPTION',action:'POSTPONE' })
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).defenseDate).toBeNull()
    expect((await db.defenseGuestInvite.findUniqueOrThrow({ where: { id: guest.invite.id } })).revokedAt).not.toBeNull()
    expect((await db.defenseConnectionSpan.findFirstOrThrow({ where: { sessionId: first.id } })).closeReason).toBe('POSTPONED')
    expect((await managedDefenseRoom(id, student, { sessionId: first.id, action: 'heartbeat', peerId })).status).toBe(409)
    expect((await decide(request({ ...schedule, agencyId: ids[1] }))).status).toBe(409)
    const notices = await db.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: 'defense-schedule:' + first.id + ':' } } })
    expect(notices).toHaveLength(2)
    expect(JSON.stringify(notices)).not.toContain(postpone.reason)
    const reschedule = { ...postpone, incidentId:undefined, incidentDisposition:undefined, requestId: prefix + '-reschedule', action: 'RESCHEDULE', lifecycleRevision: 1,
      scheduledAt: new Date(Date.now() + 86400000).toISOString(), mode: 'ZOOM', meetingUrl: 'https://zoom.us/j/12345678901' }
    expect((await changeSchedule(request({ ...reschedule, meetingUrl: 'https://zoom.us/pricing' }))).status).toBe(400)
    expect(await db.defenseSession.count({ where: { thesisId: id } })).toBe(1)
    expect((await changeSchedule(request({ ...reschedule, meetingUrl: 'http://invalid.test' }))).status).toBe(400)
    const reopened = await changeSchedule(request(reschedule))
    expect(reopened.status).toBe(200)
    const newSessionId = (await reopened.json()).newSessionId
    expect(newSessionId).not.toBe(first.id)
    expect((await (await changeSchedule(request(reschedule))).json()).newSessionId).toBe(newSessionId)
    expect(await db.defenseSession.findUniqueOrThrow({ where: { id: newSessionId } })).toMatchObject({ attempt: 2, state: 'SCHEDULED',
      mode: 'ZOOM', feeTransactionId: fee.id, committeeRevision: 0, configuredAt: null })
    expect(await db.revenueShareTransaction.count({ where: { defenseThesisId: id } })).toBe(1)
    expect((await db.revenueShareTransaction.findUniqueOrThrow({ where: { id: fee.id } })).amount).toBe(77)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).resultScore).toBeNull()
    const cancel = { ...postpone, incidentId:undefined, incidentDisposition:undefined, sessionId: newSessionId, requestId: prefix + '-cancel', action: 'CANCEL', committeeRevision: 0 }
    expect((await changeSchedule(request({ ...cancel, lifecycleRevision: 0 }))).status).toBe(200)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: newSessionId } })).state).toBe('CANCELLED')
    expect(await db.defenseScheduleDecision.count({ where: { session: { thesisId: id } } })).toBe(3)
    expect(await db.revenueShareTransaction.count({ where: { defenseThesisId: id } })).toBe(1)
    const historyReq = () => new NextRequest('https://academy.test/api/defense/scheduling?thesisId=' + id)
    expect((await (await scheduleHistory(historyReq())).json()).attempts).toHaveLength(2)
    actor = student
    expect((await scheduleHistory(historyReq())).status).toBe(403)
    actor = admin
  } finally {
    await db.revenueShareTransaction.deleteMany({ where: { agentId: { in: ids } } })
    await db.agentApplication.deleteMany({ where: { id: { in: ids } } })
    await db.enrollment.delete({ where: { id: enrollment.id } })
  }
})


pgTest('attempt archive, provider switching and optional advisory never reset human evaluation', async () => {
  const { GET: archiveRead, POST: archiveAction, PUT: archiveUpload } = await import('@/app/api/defense/archive/route')
  const { createScheduledDefenseSession } = await import('@/lib/defense-sessions')
  const { createDefenseGuestInvite } = await import('@/lib/defense-invites')
  const { managedDefenseRoom } = await import('@/lib/managed-defense-room')
  const { GET: legacyContext } = await import('@/app/api/defense/context/route')
  const originalSummarize = summarize
  const initial = await fixture('-archive-provider')
  const id = initial.id
  try {
    const scheduled = await db.thesisSubmission.update({ where: { id }, data: {
      status: 'SCHEDULED', extractionStatus: 'READY', supervisorReadyVersion: 1, defenseDate: new Date(), defenseMode: 'ACADEMY',
    } })
    const created = await db.$transaction(tx => createScheduledDefenseSession(tx, scheduled, admin.id))
    const session = await db.defenseSession.update({ where: { id: created.id }, data: {
      chairUserId: supervisor.id, quorum: 1, configuredAt: new Date(), committeeRevision: 1,
      members: { create: { userId: supervisor.id, nameSnapshot: supervisor.name } },
    } })
    const startAt = new Date()
    await db.defenseSession.update({ where: { id: session.id }, data: { state: 'IN_PROGRESS', startedAt: startAt, lifecycleRevision: 1 } })
    await db.thesisSubmission.update({ where: { id }, data: { defenseStatus: 'IN_PROGRESS' } })
    const guest = await createDefenseGuestInvite(db, { thesisId: id, sessionId: session.id, name: 'ضيف', expiresAt: new Date(Date.now() + 3600000) })
    const peerId = prefix + '-archive-peer'
    expect((await managedDefenseRoom(id, student, { sessionId: session.id, action: 'join', peerId })).status).toBe(200)
    const { loadManagedDefenseVoiceContext, parseManagedDefenseVoiceScope } = await import('@/lib/managed-defense-voice')
    const chairPeer = prefix + '-advisory-chair'
    const scope = { sessionId: session.id, peerId: chairPeer, committeeRevision: 1, lifecycleRevision: 1 }
    expect(parseManagedDefenseVoiceScope({ ...scope, lifecycleRevision: '1' })).toBeNull()
    expect(await loadManagedDefenseVoiceContext(supervisor, id, scope, db)).toBeNull()
    expect((await managedDefenseRoom(id, supervisor, { sessionId: session.id, action: 'join', peerId: chairPeer })).status).toBe(200)
    const chairPoll = await (await managedDefenseRoom(id, supervisor, { sessionId: session.id, peerId: chairPeer }, true)).json()
    expect(chairPoll.advisorScope).toEqual(scope)
    expect((await (await managedDefenseRoom(id, student, { sessionId: session.id, peerId }, true)).json()).advisorScope).toBeNull()
    expect(await loadManagedDefenseVoiceContext(student, id, { ...scope, peerId }, db)).toBeNull()
    expect(await loadManagedDefenseVoiceContext(outsider, id, scope, db)).toBeNull()
    expect(await loadManagedDefenseVoiceContext(admin, id, scope, db)).toBeNull()
    expect(await loadManagedDefenseVoiceContext(supervisor, id, { ...scope, committeeRevision: 0 }, db)).toBeNull()
    expect(await loadManagedDefenseVoiceContext(supervisor, id, { ...scope, peerId }, db)).toBeNull()
    await db.thesisSubmission.update({ where: { id }, data: { digest: { summary: 'SYNTHETIC_CHAIR_CONTEXT_ONLY' } } })
    const previousAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { id: scheduled.admissionId! }, select: { status: true } })
    try {
      await db.admissionApplication.update({ where: { id: scheduled.admissionId! }, data: { status: 'SCHEDULED' } })
      const prepared = await loadManagedDefenseVoiceContext(supervisor, id, scope, db)
      expect(prepared?.revision).toHaveLength(64)
      expect(prepared?.context).toContain(scheduled.title)
      expect(await loadManagedDefenseVoiceContext(supervisor, id, { ...scope, lifecycleRevision: 0 }, db)).toBeNull()
      await db.defenseParticipant.updateMany({ where: { peerId: chairPeer }, data: { lastSeenAt: new Date(Date.now() - 120000) } })
      expect(await loadManagedDefenseVoiceContext(supervisor, id, scope, db)).toBeNull()
    } finally {
      await db.admissionApplication.update({ where: { id: scheduled.admissionId! }, data: previousAdmission })
      await managedDefenseRoom(id, supervisor, { sessionId: session.id, action: 'leave', peerId: chairPeer })
    }
    const act = (fields: object) => archiveAction(request({ sessionId: session.id, committeeRevision: 1, lifecycleRevision: 1, confirmed: true, ...fields }))
    const read = (entryId?: string, sessionId = session.id) => archiveRead(new NextRequest('https://academy.test/api/defense/archive?' + new URLSearchParams({ sessionId, ...(entryId ? { entryId } : {}) })))
    const upload = (body: Uint8Array, requestId = prefix + '-recording', mime = 'video/webm') => archiveUpload(new NextRequest('https://academy.test/api/defense/archive?' + new URLSearchParams({ sessionId: session.id,
      requestId, committeeRevision: '1', lifecycleRevision: '1', confirmed: 'true' }), { method: 'PUT', headers: { 'Content-Type': mime }, body: new Uint8Array(body).buffer }))
    actor = student
    expect((await read()).status).toBe(404)
    expect((await legacyContext(new NextRequest('https://academy.test/api/defense/context?thesisId=' + id))).status).toBe(409)
    expect((await act({ action: 'MINUTES', requestId: prefix + '-minutes', reason: 'محضر إضافي خاص بالمحاولة' })).status).toBe(404)
    actor = outsider
    expect((await read()).status).toBe(404)
    actor = supervisor
    const minutes = { action: 'MINUTES', requestId: prefix + '-minutes', reason: 'محضر إضافي خاص بالمحاولة' }
    const saved = await act(minutes)
    expect(saved.status).toBe(200)
    expect((await (await act(minutes)).json()).duplicate).toBe(true)
    expect((await act({ ...minutes, reason: 'محضر مختلف لنفس الطلب' })).status).toBe(409)
    const roomMessage = { sessionId: session.id, peerId, action: 'message', requestId: prefix + '-room-message', content: 'رسالة عامة للمناقشة', role: 'AI_EXPERT', senderName: 'اسم مزور' }
    const msgResponse = await managedDefenseRoom(id, student, roomMessage)
    expect(msgResponse.status).toBe(200)
    expect((await (await managedDefenseRoom(id, student, roomMessage)).json()).duplicate).toBe(true)
    expect((await managedDefenseRoom(id, student, { ...roomMessage, content: 'نص مختلف' })).status).toBe(409)
    expect((await managedDefenseRoom(id, outsider, roomMessage)).status).toBe(403)
    expect((await managedDefenseRoom(id, student, { ...roomMessage, sessionId: 'wrong-session' })).status).toBe(409)
    const chat = await (await managedDefenseRoom(id, student, { sessionId: session.id, peerId }, true)).json()
    expect(chat.messages).toHaveLength(1)
    expect(chat.messages[0]).toMatchObject({ role: 'ROOM_MESSAGE', content: roomMessage.content, senderName: student.name })
    expect(JSON.stringify(chat.messages)).not.toContain(minutes.reason)
    expect(JSON.stringify(chat.messages)).not.toContain('اسم مزور')
    const bytes = new Uint8Array([0x1a,0x45,0xdf,0xa3,1,2,3,4,5,6,7,8,9,10,11,12])
    expect((await upload(new Uint8Array(16), prefix + '-invalid')).status).toBe(400)
    const { createHash } = await import('node:crypto')
    const hash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex')
    const partSize = 2 * 1024 * 1024
    const recording = new Uint8Array(5 * 1024 * 1024 + 19)
    recording.set(bytes)
    const manifest = { sessionId: session.id, requestId: prefix + '-recording', committeeRevision: '1', lifecycleRevision: '1',
      confirmed: 'true', total: '3', fileSize: String(recording.length), fileSha256: hash(recording) }
    const chunkRequest = (fields: Record<string,string>, body?: Uint8Array) => archiveUpload(new NextRequest(
      'https://academy.test/api/defense/archive?' + new URLSearchParams({ ...manifest, ...fields }),
      { method: 'PUT', headers: { 'Content-Type': 'video/webm' }, ...(body ? { body: new Uint8Array(body).buffer } : {}) }))
    const part = (index: number) => recording.slice(index * partSize, Math.min(recording.length, (index + 1) * partSize))
    const sendPart = (index: number, body = part(index), fields: Record<string,string> = {}) =>
      chunkRequest({ uploadAction: 'chunk', index: String(index), partSha256: hash(body), ...fields }, body)
    const complete = () => chunkRequest({ uploadAction: 'complete' })
    actor = student
    expect((await sendPart(0)).status).toBe(404)
    actor = outsider
    expect((await sendPart(0)).status).toBe(404)
    actor = supervisor
    expect((await sendPart(0, part(0), { partSha256: '0'.repeat(64) })).status).toBe(400)
    expect((await sendPart(0, part(0), { lifecycleRevision: '0' })).status).toBe(409)
    expect((await sendPart(0)).status).toBe(200)
    expect((await (await sendPart(0)).json()).duplicate).toBe(true)
    const altered = part(0); altered[20] ^= 1
    expect((await sendPart(0, altered)).status).toBe(409)
    expect((await complete()).status).toBe(409)
    expect((await sendPart(2)).status).toBe(200)
    expect((await sendPart(1)).status).toBe(200)
    const uploaded = await Promise.all([complete(), complete()])
    expect(uploaded.map(response => response.status)).toEqual([200, 200])
    const results = await Promise.all(uploaded.map(response => response.json()))
    const entryId = results[0].entryId
    expect(results[1].entryId).toBe(entryId)
    expect(results.filter(result => !result.duplicate)).toHaveLength(1)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'RECORDING' } })).toBe(1)
    expect(await db.defenseRecordingUploadChunk.count({ where: { sessionId: session.id } })).toBe(0)
    expect((await (await complete()).json()).duplicate).toBe(true)
    expect((await (await upload(recording)).json()).duplicate).toBe(true)
    const downloaded = await read(entryId)
    expect(downloaded.status).toBe(200)
    expect(hash(new Uint8Array(await downloaded.arrayBuffer()))).toBe(manifest.fileSha256)
    const file = await db.defenseSessionArchive.findUniqueOrThrow({ where: { id: entryId } })
    expect(await canAccessStorageKeyWithClient(db, file.storageKey!, student)).toBe(false)
    expect(await canAccessStorageKeyWithClient(db, file.storageKey!, admin)).toBe(false)
    const { GET: historicalRecording } = await import('@/app/api/admin/defense-recording/route')
    const historicalReq = new NextRequest('https://academy.test/api/admin/defense-recording?thesisId=' + id)
    expect((await historicalRecording(historicalReq)).status).toBe(403)
    actor = admin
    await db.thesisSubmission.update({ where: { id }, data: { recordingStorageKey: file.storageKey } })
    expect((await historicalRecording(historicalReq)).status).toBe(403)
    await db.thesisSubmission.update({ where: { id }, data: { recordingStorageKey: null } })
    actor = supervisor
    const { handleStorageFileGet } = await import('@/lib/storage-file-handler')
    for (const key of [file.storageKey!, 'defense-recordings/' + student.id + '/historic.webm']) {
      for (const suffix of ['', '?download=1&expires=9999999999999&signature=not-a-real-signature']) {
        const generic = await handleStorageFileGet(new NextRequest('https://academy.test/api/files/' + key + suffix), { params: { key: key.split('/') } })
        expect(generic.status).toBe(403)
      }
      expect(await canAccessStorageKeyWithClient(db, key, admin)).toBe(false)
      expect(await canAccessStorageKeyWithClient(db, key, student)).toBe(false)
    }
    expect((await read(entryId)).status).toBe(200)
    const originalRecording = defenseArchiveFiles.get(file.storageKey!)!
    const tamperedRecording = Buffer.from(originalRecording.buffer)
    tamperedRecording[tamperedRecording.length - 1] ^= 1
    defenseArchiveFiles.set(file.storageKey!, { ...originalRecording, buffer: tamperedRecording })
    expect((await read(entryId)).status).toBe(404)
    defenseArchiveFiles.set(file.storageKey!, originalRecording)
    expect((await read(entryId)).status).toBe(200)
    actor = student
    expect((await read(entryId)).status).toBe(404)
    actor = supervisor
    const switchAction = { action: 'SWITCH_PROVIDER', requestId: prefix + '-switch', mode: 'ZOOM',
      meetingUrl: 'https://zoom.us/j/12345678901', reason: 'تعذر الاتصال المستمر بالقاعة' }
    expect((await act({ ...switchAction, meetingUrl: 'http://invalid.test' })).status).toBe(400)
    expect((await act({ ...switchAction, meetingUrl: 'https://zoom.us/pricing' })).status).toBe(400)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).mode).toBe('ACADEMY')
    expect((await act(switchAction)).status).toBe(200)
    expect((await (await act(switchAction)).json()).duplicate).toBe(true)
    const updated = await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })
    expect(updated).toMatchObject({ id: session.id, mode: 'ZOOM', state: 'IN_PROGRESS', startedAt: startAt, lifecycleRevision: 2, committeeRevision: 1 })
    expect(await db.defenseSession.count({ where: { thesisId: id } })).toBe(1)
    expect((await db.defenseGuestInvite.findUniqueOrThrow({ where: { id: guest.invite.id } })).revokedAt).not.toBeNull()
    expect((await db.defenseConnectionSpan.findFirstOrThrow({ where: { sessionId: session.id, peerId } })).closeReason).toBe('PROVIDER_SWITCH')
    expect((await managedDefenseRoom(id, student, { sessionId: session.id, action: 'join', peerId })).status).toBe(409)
    const aiAction = { action: 'AI_QUESTION', lifecycleRevision: 2, requestId: prefix + '-ai', focus: 'METHODOLOGY' }
    summarize = async () => { throw Error('provider failure') }
    expect((await act(aiAction)).status).toBe(503)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'AI_QUESTION' } })).toBe(0)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).state).toBe('IN_PROGRESS')
    summarize = async () => 'كيف تبرر اختيار المنهجية المستخدمة في البحث؟'
    expect((await act(aiAction)).status).toBe(200)
    expect((await (await act(aiAction)).json()).duplicate).toBe(true)
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).aiScore).toBeNull()
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).resultScore).toBeNull()
    expect((await act({ ...switchAction, lifecycleRevision: 2, requestId: prefix + '-return', mode: 'ACADEMY', meetingUrl: '' })).status).toBe(200)
    expect((await managedDefenseRoom(id, student, { sessionId: session.id, action: 'join', peerId: peerId + '-new' })).status).toBe(200)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).startedAt).toEqual(startAt)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id } })).toBe(6)
    const rejoined = await (await managedDefenseRoom(id, student, { sessionId: session.id, peerId: peerId + '-new' }, true)).json()
    expect(rejoined.messages).toHaveLength(1)
    expect(rejoined.messages[0].content).toBe(roomMessage.content)
    expect(JSON.stringify(rejoined.messages)).not.toContain('كيف تبرر')
    // An old private proposal cannot become public after a provider revision.
    const oldProposal = await db.defenseSessionArchive.findFirstOrThrow({ where: { sessionId: session.id, kind: 'AI_QUESTION' } })
    const publishAction = { action: 'AI_QUESTION_PUBLISH', lifecycleRevision: 3, requestId: prefix + '-publish',
      sourceId: oldProposal.id, publicText: 'ما مبررات اختيار المنهج؟' }
    expect((await act(publishAction)).status).toBe(409)
    const fresh = await act({ ...aiAction, lifecycleRevision: 3, requestId: prefix + '-fresh-ai' })
    expect(fresh.status).toBe(200)
    const freshId = (await fresh.json()).entryId
    const publish = { ...publishAction, sourceId: freshId }
    expect((await act({ ...publish, confirmed: false })).status).toBe(400)
    actor = student
    expect((await act(publish)).status).toBe(404)
    actor = supervisor
    expect((await act(publish)).status).toBe(200)
    expect((await (await act({ ...publish, requestId: prefix + '-publish-retry' })).json()).duplicate).toBe(true)
    expect((await act({ ...publish, publicText: 'نص آخر' })).status).toBe(409)
    const publicRoom = await (await managedDefenseRoom(id, student, { sessionId: session.id, peerId: peerId + '-new' }, true)).json()
    expect(publicRoom.messages).toHaveLength(2)
    expect(publicRoom.messages.some((m: { role: string; content: string }) => m.role === 'AI_QUESTION_PUBLIC' && m.content === publish.publicText)).toBe(true)
    expect(JSON.stringify(publicRoom.messages)).not.toContain('كيف تبرر')
    expect(JSON.stringify(publicRoom.messages)).not.toContain(freshId)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'AI_QUESTION_PUBLIC' } })).toBe(1)
    // The live station submits only a chair-attested public question, not
    // the provider's raw transcript. Stale revision or another peer is denied.
    const voicePeer = chairPeer + '-new'
    const studentPeer = peerId + '-new'
    const livePublish = { action: 'publish-advisory', sessionId: session.id, peerId: voicePeer,
      committeeRevision: 1, lifecycleRevision: 3, requestId: prefix + '-live-public', confirmed: true,
      content: 'ما حدود تعميم هذه النتائج؟', privateTranscript: 'PRIVATE_LIVE_RAW_TRANSCRIPT' }
    const beforePublishAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { id: scheduled.admissionId! }, select: { status: true } })
    try {
      await db.admissionApplication.update({ where: { id: scheduled.admissionId! }, data: { status: 'SCHEDULED' } })
      expect((await managedDefenseRoom(id, supervisor, livePublish)).status).toBe(403)
      expect((await managedDefenseRoom(id, supervisor, { sessionId: session.id, action: 'join', peerId: voicePeer })).status).toBe(200)
      expect((await managedDefenseRoom(id, student, { ...livePublish, peerId: studentPeer })).status).toBe(403)
      expect((await managedDefenseRoom(id, supervisor, { ...livePublish, lifecycleRevision: 1 })).status).toBe(409)
      expect((await managedDefenseRoom(id, supervisor, { ...livePublish, confirmed: false })).status).toBe(400)
      expect((await managedDefenseRoom(id, supervisor, livePublish)).status).toBe(200)
      expect((await (await managedDefenseRoom(id, supervisor, livePublish)).json()).duplicate).toBe(true)
      expect((await managedDefenseRoom(id, supervisor, { ...livePublish, content: 'محتوى مختلف' })).status).toBe(409)
      const publicAfterVoice = await (await managedDefenseRoom(id, student, { sessionId: session.id, peerId: studentPeer }, true)).json()
      expect(publicAfterVoice.messages).toHaveLength(3)
      expect(publicAfterVoice.messages.some((m: { role: string; content: string }) => m.role === 'AI_QUESTION_PUBLIC' && m.content === livePublish.content)).toBe(true)
      expect(JSON.stringify(publicAfterVoice)).not.toContain('PRIVATE_LIVE_RAW_TRANSCRIPT')
      const publicEntry = await db.defenseSessionArchive.findUniqueOrThrow({ where: { sessionId_requestId: { sessionId: session.id, requestId: 'live-question:' + livePublish.requestId } } })
      expect(JSON.stringify(publicEntry)).not.toContain('PRIVATE_LIVE_RAW_TRANSCRIPT')
      expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'AI_QUESTION_PUBLIC' } })).toBe(2)
    } finally {
      await db.admissionApplication.update({ where: { id: scheduled.admissionId! }, data: beforePublishAdmission })
      await managedDefenseRoom(id, supervisor, { sessionId: session.id, action: 'leave', peerId: voicePeer })
    }
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).resultScore).toBeNull()
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id } })).aiScore).toBeNull()
    const list = await (await read()).json()
    expect(list.entries.some((entry: { kind: string; text: string }) => entry.kind === 'ROOM_MESSAGE' && entry.text === roomMessage.content)).toBe(true)
    expect(JSON.stringify(list)).not.toContain(file.storageKey)
    expect((await read(entryId)).status).toBe(200)
    expect(await db.revenueShareTransaction.count({ where: { defenseThesisId: id } })).toBe(0)
  } finally {
    summarize = originalSummarize
    actor = admin
    await db.thesisSubmission.deleteMany({ where: { id } })
    defenseArchiveFiles.clear()
  }
})


pgTest('conditional and re-defense decisions preserve defended version, human approval and fee history', async () => {
  const {POST: outcome,GET: readOutcome}=await import('@/app/api/defense/outcomes/route')
  const {createScheduledDefenseSession}=await import('@/lib/defense-sessions')
  const {MEMBER_RUBRIC_VERSION}=await import('@/lib/defense-member-rubric')
  const key=prefix+'-outcome'
  const enrollment=await db.enrollment.create({data:{id:key,userId:student.id,programId:prefix,status:'ACTIVE'}})
  const previousAdmission=await db.admissionApplication.findUniqueOrThrow({where:{id:prefix},select:{status:true}})
  try{
    for(const scenario of ['CONDITIONAL_PASS','REVISION_REQUIRED','REDEFENSE_REQUIRED','REOPEN_FAILED']){
      // Four independent fixtures execute within milliseconds, unlike separate
      // administrative decisions in production. Reset only this fixture user's
      // outcome bucket between scenarios; real route limits remain unchanged.
      const rateStore = (globalThis as unknown as { __aactRateLimit?: Map<string, unknown> }).__aactRateLimit
      rateStore?.delete('defense-outcomes:subject:' + admin.id.toLowerCase())
      const kind=scenario==='REOPEN_FAILED'?'REDEFENSE_REQUIRED':scenario
      const thesis=await fixture('-outcome-'+scenario)
      try{
        await db.admissionApplication.update({where:{id:prefix},data:{status:'SCHEDULED'}})
        const now=new Date()
        const scheduled=await db.thesisSubmission.update({where:{id:thesis.id},data:{status:'SCHEDULED',extractionStatus:'READY',supervisorReadyVersion:1,defenseDate:now,defenseMode:'ONSITE',defenseLocation:'قاعة',defenseStatus:'COMPLETED',defenseCompletedAt:now,defenseMinutes:'محضر اللجنة الرسمي',defenseAttendance:'اللجنة والطالب'}})
        const created=await db.$transaction(tx=>createScheduledDefenseSession(tx,scheduled,admin.id))
        const session=await db.defenseSession.update({where:{id:created.id},data:{state:'COMPLETED',startedAt:now,endedAt:now,configuredAt:now,chairUserId:supervisor.id,quorum:1,committeeRevision:1,lifecycleRevision:2,members:{create:{userId:supervisor.id,nameSnapshot:supervisor.name}}}})
        await db.defenseAttendanceEvent.createMany({data:['START','END'].map(phase=>({sessionId:session.id,phase,committeeRevision:1,memberUserIds:[supervisor.id],studentPresent:true,recordedById:admin.id,reason:'توثيق الحضور البشري',minutes:phase==='END'?'محضر اللجنة الرسمي':null}))})
        const evaluation=await db.defenseMemberEvaluation.create({data:{sessionId:session.id,userId:supervisor.id,nameSnapshot:supervisor.name,requestId:key+'-evaluation',payloadHash:'fixture',rubricVersion:MEMBER_RUBRIC_VERSION,criteria:{methodology:8,results:8,contribution:8,literature:8,presentation:8},score:80,note:'تقييم اللجنة',committeeRevision:1,lifecycleRevision:2}})
        await db.defenseEvaluationApproval.create({data:{sessionId:session.id,requestId:key+'-approval',payloadHash:'fixture',rubricVersion:MEMBER_RUBRIC_VERSION,evaluationIds:[evaluation.id],score:80,reason:'اعتماد التقييم',actorId:admin.id,actorName:admin.name,committeeRevision:1,lifecycleRevision:2}})
        if(scenario==='REOPEN_FAILED'){
          actor=admin
          const failed=await decide(request({id:thesis.id,action:'RESULT',fileVersion:1,sessionId:session.id,resultScore:80,writtenScore:70,passed:false,reviewNote:'قرار عدم الاجتياز'}))
          expect(failed.status).toBe(200)
          expect((await db.thesisSubmission.findUniqueOrThrow({where:{id:thesis.id}})).passed).toBe(false)
        }
        const decision={sessionId:session.id,requestId:key+'-decision',action:scenario==='REOPEN_FAILED'?'REOPEN_FAILED':'DECIDE',kind,reason:'سبب إداري سري مستقل',studentInstructions:'تعليمات التعديلات الموجهة للطالب',fileVersion:1,committeeRevision:1,lifecycleRevision:2,confirmed:true}
        actor=student
        expect((await outcome(request(decision))).status).toBe(403)
        expect((await readOutcome(new NextRequest('https://academy.test/api/defense/outcomes?sessionId='+session.id))).status).toBe(403)
        actor=admin
        expect((await outcome(request({...decision,fileVersion:0}))).status).toBe(409)
        expect((await outcome(request(decision))).status).toBe(200)
        expect((await (await outcome(request(decision))).json()).duplicate).toBe(true)
        const reopened=await db.thesisSubmission.findUniqueOrThrow({where:{id:thesis.id}})
        expect(reopened).toMatchObject({status:kind==='REDEFENSE_REQUIRED'?'SUBMITTED':'FINAL_NEEDS_REVISION',passed:null,resultScore:null,defenseDate:null,defenseMinutes:null})
        expect((await db.defenseSession.findUniqueOrThrow({where:{id:session.id}})).state).toBe('COMPLETED')
        expect(await db.defenseMemberEvaluation.count({where:{sessionId:session.id}})).toBe(1)
        const notices=await db.notificationOutbox.findMany({where:{idempotencyKey:{startsWith:'defense-outcome:'+session.id+':'}}})
        expect(notices.length).toBe(2);expect(JSON.stringify(notices)).not.toContain(decision.reason)
        expect(JSON.stringify(notices)).not.toContain(decision.studentInstructions)
        expect(new Set(notices.map(n=>n.recipientUserId))).toEqual(new Set([student.id,supervisor.id]))
        const resolve={...decision,requestId:key+'-resolve',kind:'',action:kind==='CONDITIONAL_PASS'?'CONFIRM_CONDITIONAL':'SCHEDULE_REDEFENSE',writtenScore:77,committeeConfirmedRevision:true,scheduledAt:new Date(Date.now()+86400000).toISOString(),mode:'ZOOM',meetingUrl:'https://zoom.us/j/12345678901'}
        if(kind!=='REDEFENSE_REQUIRED'){
          expect((await outcome(request(resolve))).status).toBe(409)
          await db.thesisFileVersion.create({data:{thesisId:thesis.id,version:1,storageKey:scheduled.fileStorageKey!}})
          await db.thesisSubmission.update({where:{id:thesis.id},data:{status:'SUBMITTED',fileVersion:2,supervisorReadyVersion:2,extractionStatus:'READY',fileStorageKey:'thesis/'+key+'-revised'}})
          resolve.fileVersion=2
        }
        if (kind !== 'CONDITIONAL_PASS') {
          expect((await outcome(request({ ...resolve, meetingUrl: 'https://zoom.us/pricing' }))).status).toBe(400)
          expect(await db.defenseSession.count({ where: { thesisId: thesis.id } })).toBe(1)
        }
        const resolved=await outcome(request(resolve))
        expect(resolved.status).toBe(200)
        expect((await (await outcome(request(resolve))).json()).duplicate).toBe(true)
        const current=await db.thesisSubmission.findUniqueOrThrow({where:{id:thesis.id}})
        if(kind==='CONDITIONAL_PASS')expect(current).toMatchObject({status:'RESULT_APPROVED',passed:true,writtenScore:77,resultScore:80})
        else {
          expect(current).toMatchObject({status:'SCHEDULED',passed:null,resultScore:null,defenseStatus:null})
          const next=await db.defenseSession.findFirstOrThrow({where:{thesisId:thesis.id},orderBy:{attempt:'desc'}})
          expect(next).toMatchObject({attempt:2,committeeRevision:0,state:'SCHEDULED',feeTransactionId:null})
          expect(next.id).not.toBe(session.id)
        }
        expect(await db.defenseOutcomeDecision.count({where:{sessionId:session.id}})).toBe(scenario==='REOPEN_FAILED'?3:2)
        if(scenario==='REOPEN_FAILED')expect(await db.defenseOutcomeDecision.findUniqueOrThrow({where:{sessionId_phase:{sessionId:session.id,phase:'DECISION'}}})).toMatchObject({kind:'NOT_PASSED',writtenScore:70,defenseScore:80})
        expect(await db.revenueShareTransaction.count({where:{defenseThesisId:thesis.id}})).toBe(0)
      }finally{actor=admin;await db.thesisSubmission.deleteMany({where:{id:thesis.id}})}
    }
  }finally{
    actor=admin
    await db.admissionApplication.update({where:{id:prefix},data:previousAdmission})
    await db.enrollment.deleteMany({where:{id:enrollment.id}})
  }
})

// One student from public registration through actual academic decisions,
// research and certificate. Only course materials and staff accounts are
// fixtures. Real Next.js route handlers own every student state transition.
// External email, AI responses, and request-local cookie transport are doubles.
pgTest('continuous full student research journey through certificate issuance', async () => {
  const id = prefix + '-continuous'
  const learner = { id: id + '-pending', role: 'STUDENT', name: 'طالب اختبار أكاديمي' }
  const email = id + '@example.test'
  const password = 'QA-Only-Password!42'
  const title = 'دراسة أثر الحوكمة على الأداء المؤسسي'
  const abstract = 'تدرس الخطة أثر الحوكمة على الأداء المؤسسي باستخدام المقابلات وتحليل البيانات وتوضح العينة والمنهج والأهداف.'
  const rationale = 'موضوع بحث مرتبط بالتخصص ويتيح دراسة تطبيقية واضحة.'
  const { calculateFinalGrade } = await import('@/lib/final-grade')
  const { POST: evaluate } = await import('@/app/api/defense/evaluations/route')
  const { POST: graduate } = await import('@/app/api/admin/graduation-requests/route')
  const { completeEnrollmentIfEligible } = enrollment_completionExports
  const { POST: register } = await import('@/app/api/auth/register/route')
  const { POST: login } = await import('@/app/api/auth/login/route')
  const { GET: verifyEmail } = await import('@/app/api/auth/verify-email/route')
  const { POST: admit } = await import('@/app/api/admissions/route')
  const { PATCH: admitDecision } = await import('@/app/api/admin/admissions/route')
  const { POST: checkout } = await import('@/app/api/payments/checkout/route')
  const { POST: uploadProof } = await import('@/app/api/payments/proofs/route')
  const { PATCH: reviewProof } = await import('@/app/api/admin/payments/proofs/[id]/route')
  const { PATCH: directConfirm } = await import('@/app/api/admin/payments/route')
  const { POST: tuitionAppeal } = await import('@/app/api/tuition-appeals/route')
  const { PATCH: tuitionDecision } = await import('@/app/api/admin/tuition-appeals/route')
  const { POST: installment } = await import('@/app/api/payments/installment/route')
  const { POST: progress } = await import('@/app/api/progress/route')
  const { GET: unitExam, POST: startUnitExam } = await import('@/app/api/exam/detail/route')
  const { POST: submitUnitExam } = await import('@/app/api/exam/submit/route')
  const { GET: readDraft, POST: saveDraft } = await import('@/app/api/exam-draft/route')
  const { POST: submitAssignment } = await import('@/app/api/assignments/route')
  const { PATCH: gradeAssignment } = await import('@/app/api/admin/assignments/route')
  const { POST: startProgramExam } = await import('@/app/api/program-exam/start/route')
  const { POST: submitProgramExam } = await import('@/app/api/program-exam/submit/route')
  const { POST: examAppeal, PATCH: reviewExamAppeal } = await import('@/app/api/program-exam/appeal/route')
  const { POST: approveGrade } = await import('@/app/api/admin/grade-approvals/route')
  const { POST: approveSemester } = await import('@/app/api/admin/semester-approvals/route')
  let admissionId = ''
  let enrollmentId = ''
  const scope = { enrollmentId: '', admissionId: '', userId: '', programId: id }
  const studentView = () => studentThesis(new NextRequest('https://academy.test/api/thesis?admissionId=' + admissionId))
  const check = async (response: Response, label: string, status = 200) => {
    const body = await response.json().catch(() => ({}))
    expect(response.status, label + ': ' + JSON.stringify(body).slice(0, 500)).toBe(status)
    return body
  }
  const ownedIds = new Set<string>([id])
  const bufferKeys = new Set<string>()
  let thesisId = ''
  const savedAppUrl = process.env.NEXT_PUBLIC_APP_URL
  if (!url || process.env.VERCEL_ENV === 'production' || new URL(url).hostname !== '127.0.0.1') throw Error('Isolated journey only')
  if (Object.keys(process.env).some(key => /^(AACT_S3_|SMTP_|RESEND_API_KEY$|STRIPE_SECRET_KEY$|PAYPAL_CLIENT_SECRET$)/.test(key) && process.env[key])) throw Error('External credentials prohibited in isolated journey')
  process.env.NEXT_PUBLIC_APP_URL = 'https://academy.test'
  realGraduationScope = id
  realGraduationIds.add(id)
  realAuthJourney = true
  // Reset only test actors' in-memory rate buckets between independent cases.
  const rateStore = (globalThis as unknown as { __aactRateLimit?: Map<string, unknown> }).__aactRateLimit
  if (rateStore) for (const key of rateStore.keys()) {
    if ([admin.id, supervisor.id, outsider.id].some(subject => key.endsWith(':subject:' + subject.toLowerCase()))) rateStore.delete(key)
  }
  try {
    // Staff and published academic content are fixture inputs, never results.
    for (const staff of [admin, supervisor, outsider]) {
      const account = await db.user.findUniqueOrThrow({ where: { id: staff.id } })
      await db.user.update({ where: { id: staff.id }, data: { password: authExports.hashPassword(password) } })
      actor = staff
      await check(await login(request({ email: account.email, password })), 'staff sign in')
    }
    const program = await db.program.create({ data: { id, slug: id, titleAr: 'برنامج رحلة الطالب المتصلة', category: 'MASTERS',
      description: 'منهاج اصطناعي للاختبار فقط', semestersCount: 2, maxStudyDays: 180, price: 1200,
      admissionRules: { requiredDocuments: ['DEGREE', 'ID', 'PHOTO', 'CV'] },
      academicApproved: true, academicApprovedAt: new Date(), academicApprovedById: admin.id, academicReadinessStatus: 'APPROVED', registrationStatus: 'OPEN' } })
    const curriculum: Array<{ semester: number; unit: { id: string }; quiz: { id: string; questions: Array<{ id: string }> }; exam: { id: string; questions: Array<{ id: string }> }; assignment: { id: string } }> = []
    for (const semester of [1, 2]) {
      const unit = await db.unit.create({ data: { programId: id, semester, order: 1,
        title: 'QA وحدة الفصل ' + semester, content: JSON.stringify([{ heading: 'الحوكمة', body: 'الرقابة والمساءلة وإدارة المخاطر' }]), status: 'APPROVED' } })
      const quiz = await db.exam.create({ data: { unitId: unit.id, title: 'QA quiz ' + semester, status: 'READY', passScore: 60,
        questions: { create: { order: 1, type: 'MCQ', text: 'ما مبدأ الحوكمة؟', options: '["المساءلة","تجاهل الرقابة"]', correctAnswer: '0', points: 100 } } }, include: { questions: true } })
      const exam = await db.programExam.create({ data: { programId: id, semester, title: 'QA semester ' + semester,
        status: 'READY', totalPoints: 100, passScore: 60, questions: { create: { order: 1, type: 'MCQ', text: 'ما هدف الرقابة؟',
          options: '["تحسين الأداء","إلغاء المساءلة"]', correctAnswer: '0', points: 100, status: 'PUBLISHED' } } }, include: { questions: true } })
      const assignment = await db.programAssignment.create({ data: { programId: id, semester, title: 'واجب الحوكمة ' + semester,
        description: 'حلل أثر المساءلة على المخاطر المؤسسية', type: 'CASE_STUDY', status: 'PUBLISHED', points: 100, weight: 20 } })
      curriculum.push({ semester, unit, quiz, exam, assignment })
    }

    actor = learner
    verificationLink = ''
    const registered = await check(await register(new NextRequest('https://academy.test/api/auth/register', {
      method: 'POST', headers: { 'x-aact-register-form': 'web', 'host': 'academy.test', 'origin': 'https://academy.test', 'content-type': 'application/json' },
      body: JSON.stringify({ name: learner.name, email, password, phone: '+15550100101', country: 'كندا' }),
    })), 'public student registration')
    learner.id = registered.user.id
    ownedIds.add(learner.id)
    expect(registered.requiresEmailVerification).toBe(true)
    expect(verificationLink).toContain('/api/auth/verify-email?token=')
    expect((await check(await login(request({ email, password })), 'unverified login refused', 403)).code).toBe('EMAIL_NOT_VERIFIED')
    const emailVerificationResponse = await verifyEmail(new NextRequest(verificationLink))
    expect(emailVerificationResponse.headers.get('location')).toContain('email_verified=1')
    expect((await db.user.findUniqueOrThrow({ where: { id: learner.id } })).emailVerifiedAt).not.toBeNull()
    expect((await check(await login(request({ email, password })), 'student verified login')).user.id).toBe(learner.id)
    expect(journeyCookies.has(learner.id)).toBe(true)
    expect(await db.session.count({ where: { userId: learner.id } })).toBe(1)
    console.log('PLATFORM 1/6: registration, email verification and persisted authenticated session')

    async function documentBytes(label: string) {
      const doc = await PDFDocument.create()
      doc.addPage().drawText('Synthetic QA only: ' + label)
      return new Uint8Array(await doc.save())
    }
    const form = new FormData()
    Object.entries({ fullName: learner.name, fullNameEn: 'Test Academic Student', email, phone: '+15550100101',
      country: 'كندا', nationalId: 'QA-123456789', birthDate: '1990-01-01', address: 'Synthetic test address',
      education: 'BACHELOR', program: program.titleAr, programId: id, acknowledged: 'true' }).forEach(([key, value]) => form.set(key, value))
    for (const type of ['DEGREE', 'ID', 'PHOTO', 'CV']) form.set('doc_' + type, new File([await documentBytes(type)], 'qa-' + type + '.pdf', { type: 'application/pdf' }))
    const admission = await check(await admit(new NextRequest('https://academy.test/api/admissions', { method: 'POST', body: form })), 'student applies with four documents')
    const storedAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { reference: admission.reference } })
    admissionId = storedAdmission.id
    scope.admissionId = admissionId
    scope.userId = learner.id
    realGraduationIds.add(admissionId)
    ownedIds.add(admissionId)
    expect(storedAdmission).toMatchObject({ userId: learner.id, programId: id, status: 'AWAITING_FEE' })
    expect(await db.admissionDocument.count({ where: { admissionId } })).toBe(4)
    const appFee = await db.payment.findFirstOrThrow({ where: { admissionId, purpose: 'APPLICATION_FEE' } })
    actor = admin
    await check(await admitDecision(request({ id: admissionId, status: 'AWAITING_TUITION' })), 'admission before application fee refused', 400)

    // Real manual payment path, but never real money: student chooses a
    // payment method, uploads a generated receipt, admin rejects/accepts it.
    const pay = async (payment: { id: string; invoiceNo: string; amount: number }, rejectFirst = false) => {
      ownedIds.add(payment.id)
      actor = learner
      await check(await checkout(request({ invoiceNo: payment.invoiceNo, method: 'DIRECT_PAYMENT' })), 'select manual payment')
      const uploadReceipt = async (suffix: string) => {
        const data = new FormData()
        data.set('paymentId', payment.id)
        data.set('amount', String(payment.amount))
        data.set('file', new File([await documentBytes(payment.id + suffix)], 'qa-receipt.pdf', { type: 'application/pdf' }))
        const proof = (await check(await uploadProof(new NextRequest('https://academy.test/api/payments/proofs', { method: 'POST', body: data })), 'student uploads payment proof')).proof
        ownedIds.add(proof.id)
        expect(proof.status).toBe('PENDING')
        return proof
      }
      let proof = await uploadReceipt('-first')
      actor = admin
      await check(await directConfirm(request({ id: payment.id })), 'cannot bypass pending proof', 409)
      if (rejectFirst) {
        await check(await reviewProof(request({ action: 'REJECT', reason: 'إثبات تجريبي يحتاج نسخة أوضح' }), { params: Promise.resolve({ id: proof.id }) }), 'reject proof')
        expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('UNPAID')
        actor = learner
        proof = await uploadReceipt('-replacement')
        actor = admin
      }
      const paid = await check(await reviewProof(request({ action: 'ACCEPT', reason: 'مطابقة إيصال اصطناعي في قاعدة الاختبار' }), { params: Promise.resolve({ id: proof.id }) }), 'approve proof and settle invoice')
      expect(paid.receiptNo).toBeTruthy()
      expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PAID')
      await check(await reviewProof(request({ action: 'ACCEPT' }), { params: Promise.resolve({ id: proof.id }) }), 'cannot settle same proof twice', 409)
      actor = learner
    }
    await pay(appFee, true)
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('UNDER_REVIEW')
    actor = admin
    await check(await admitDecision(request({ id: admissionId, supervisorId: supervisor.id })), 'assign human supervisor')
    await check(await admitDecision(request({ id: admissionId, status: 'AWAITING_TUITION' })), 'real admission approval creates tuition invoice')
    const tuition = await db.payment.findFirstOrThrow({ where: { admissionId, purpose: 'TUITION' } })
    expect(tuition.amount).toBe(1200)
    actor = learner
    const appeal = (await check(await tuitionAppeal(request({ admissionId, requestedInitialAmount: 300,
      proposedSchedule: '300 ثم 300 ثم 600', reason: 'أطلب تقسيم الرسوم الدراسية على ثلاث دفعات.' })), 'student requests installment plan')).appeal
    ownedIds.add(appeal.id)
    expect(appeal.status).toBe('PENDING')
    await check(await installment(request({ admissionId, amount: 300 })), 'installment cannot precede approval', 400)
    actor = admin
    await check(await tuitionDecision(request({ id: appeal.id, decision: 'APPROVE', approvedInitialAmount: 300,
      firstSemesterRequiredAmount: 600, finalRequiredAmount: 1200, adminNote: 'اعتماد خطة الدفعات الاختبارية' })), 'admin approves installment plan')
    actor = learner
    const makeInstallment = async (amount: number) => (await check(await installment(request({ admissionId, amount })), 'student creates installment')).payment
    await pay(await makeInstallment(300))
    const enrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: learner.id, programId: id } } })
    enrollmentId = enrollment.id
    scope.enrollmentId = enrollmentId
    realGraduationIds.add(enrollmentId)
    ownedIds.add(enrollmentId)
    expect(enrollment.status).toBe('ACTIVE')
    expect((await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId } })).basis).toBe('ENROLLMENT')
    expect(await db.enrollmentSemesterState.count({ where: { enrollmentId } })).toBe(2)
    const ready = (semester: number) => progress(request({ programId: id, semester, action: 'READY_FOR_EXAM' }))
    expect((await check(await ready(1), 'first semester fee gate before half paid', 402)).code).toBe('TUITION_HALF_REQUIRED')
    await pay(await makeInstallment(300))
    expect((await db.payment.findMany({ where: { admissionId, purpose: 'TUITION_INSTALLMENT', status: 'PAID' } })).reduce((sum, p) => sum + p.amount, 0)).toBe(600)
    console.log('PLATFORM 2/6: documents, fee rejection/resubmission, admission, installments and tuition gate')

    const proposal = () => proposeTitle(request({ admissionId, programId: id, proposedTitle: title, rationale }))
    expect((await check(await studentView(), 'before academic eligibility')).thesisGate.open).toBe(false)
    await check(await proposal(), 'title blocked before approved semesters', 403)
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId)).toBe(false)
    expect((await completeEnrollmentIfEligible(scope)).ok).toBe(false)
    const unitDetail = (examId: string) => unitExam(new NextRequest('https://academy.test/api/exam/detail?examId=' + examId))
    const approve = async (attemptId: string, targetType: 'UNIT_EXAM' | 'PROGRAM_EXAM') => {
      ownedIds.add(attemptId)
      actor = admin
      await check(await approveGrade(request({ targetType, attemptId, note: 'مصادقة درجة من المحاولة المسلمة' })), 'approve actual attempt grade')
      actor = learner
    }
    await check(await unitDetail(curriculum[1].quiz.id), 'second semester locked before first approved result', 403)
    for (const { semester, unit, quiz, exam, assignment } of curriculum) {
      if (semester === 2) {
        expect((await check(await ready(2), 'second semester locked by remaining tuition', 402)).code).toBe('TUITION_FULL_REQUIRED')
        await pay(await makeInstallment(600))
      }
      actor = learner
      await check(await progress(request({ programId: id, unitId: unit.id })), 'record study unit completion')
      const assignmentForm = new FormData()
      assignmentForm.set('assignmentId', assignment.id)
      assignmentForm.set('answerText', 'المساءلة والرقابة الداخلية تقللان المخاطر وترفعان جودة الأداء المؤسسي.')
      assignmentForm.set('file', new File([await documentBytes('coursework ' + semester)], 'assignment.pdf', { type: 'application/pdf' }))
      let work = (await check(await submitAssignment(new NextRequest('https://academy.test/api/assignments', { method: 'POST', body: assignmentForm })), 'student submits assignment file')).submission
      ownedIds.add(work.id)
      actor = admin
      await check(await gradeAssignment(request({ submissionId: work.id, status: 'NEEDS_REVISION', feedback: 'يرجى إضافة مثال تطبيقي.' })), 'assignment revision requested')
      actor = learner
      work = (await check(await submitAssignment(request({ assignmentId: assignment.id, answerText: 'مثال تطبيقي: ضبط الصلاحيات ومراجعة المؤشرات ومخاطر الاحتيال.' })), 'student revises assignment')).submission
      actor = admin
      await check(await gradeAssignment(request({ submissionId: work.id, status: 'GRADED', score: 85, feedback: 'اكتملت الإجابة التطبيقية.' })), 'human grades submitted assignment')
      actor = learner
      const qid = quiz.questions[0].id
      const preview = await check(await unitDetail(quiz.id), 'preview unit exam')
      expect(preview.questions).toEqual([])
      expect(preview.exam.draftScope).toBeNull()
      expect(await db.examAttempt.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      await check(await startUnitExam(request({ examId: quiz.id })), 'start unit exam')
      const firstAttempt = await db.examAttempt.findFirstOrThrow({ where: { userId: learner.id, examId: quiz.id, status: 'STARTED' } })
      const wrong = [{ questionId: qid, selectedOption: 1 }]
      const correct = [{ questionId: qid, selectedOption: 0 }]
      const draft = await check(await saveDraft(request({ examId: quiz.id, examType: 'UNIT', answers: wrong, current: 0 })), 'save exam draft')
      expect(draft.updatedAt).toBeTruthy()
      await check(await unitDetail(quiz.id), 'reopen running exam')
      expect(await db.examAttempt.count({ where: { userId: learner.id, examId: quiz.id, status: 'STARTED' } })).toBe(1)
      const resumed = await check(await readDraft(new NextRequest('https://academy.test/api/exam-draft?examType=UNIT&examId=' + quiz.id)), 'resume saved exam answers')
      expect(resumed.draft.answers).toEqual(wrong)
      const failed = await check(await submitUnitExam(request({ examId: quiz.id, answers: wrong })), 'submit failing unit attempt')
      expect(failed).toMatchObject({ attemptId: firstAttempt.id, passed: false, score: 0 })
      expect(JSON.stringify(failed.results)).not.toContain('correctAnswerText')
      await approve(failed.attemptId, 'UNIT_EXAM')
      await check(await startUnitExam(request({ examId: quiz.id })), 'retry failed unit exam')
      const passed = await check(await submitUnitExam(request({ examId: quiz.id, answers: correct })), 'submit correct unit answers')
      expect(passed.passed).toBe(true)
      expect(passed.attemptId).not.toBe(failed.attemptId)
      await approve(passed.attemptId, 'UNIT_EXAM')
      await check(await unitDetail(quiz.id), 'passed exam cannot restart', 409)
      expect(await db.examDraft.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      console.log('PLATFORM coursework semester ' + semester + ': study, revision, fail, resume, retry and official grade approvals')

      await check(await startProgramExam(request({ examId: exam.id })), 'semester exam requires readiness', 403)
      await check(await ready(semester), 'student marks ready for semester exam')
      await check(await startProgramExam(request({ examId: exam.id })), 'start semester exam')
      const examQ = exam.questions[0].id
      const first = await check(await submitProgramExam(request({ examId: exam.id, answers: [{ questionId: examQ, selectedOption: 1 }] })), 'submit failing semester exam')
      expect(first.passed).toBe(false)
      await check(await examAppeal(request({ attemptId: first.attemptId, reason: 'أطلب مراجعة تصحيح إجابتي قبل المحاولة التالية.' })), 'student submits result appeal')
      const raiseInput = { programId: id, semester, action: 'SEMESTER_DECISION', intent: 'EARLY_FINISH', consentToZeros: true }
      const noticeQuery = { type: 'SEMESTER_RESULT_RAISED', body: { contains: learner.name + ' نتيجة الفصل ' + semester + ' ' } }
      if (semester === 2) {
        const pending = await check(await progress(request(raiseInput)), 'student records intent while the result is unsettled')
        expect(pending.decision.status).toBe('INTENT')
        expect(await db.notification.count({ where: noticeQuery })).toBe(0)
      }
      actor = outsider
      await check(await reviewExamAppeal(request({ attemptId: first.attemptId, action: 'REJECT', response: 'غير مخول' })), 'unassigned reviewer refused', 403)
      actor = admin
      await check(await approveSemester(request({ enrollmentId, semester })), 'pending appeal prevents semester closure', 409)
      actor = supervisor
      await check(await reviewExamAppeal(request({ attemptId: first.attemptId, action: 'REJECT', response: 'تمت مراجعة الإجابة وهي غير صحيحة.' })), 'assigned supervisor resolves appeal')
      expect((await db.programExamAttempt.findUniqueOrThrow({ where: { id: first.attemptId } })).appealStatus).toBe('REVIEWED')
      await approve(first.attemptId, 'PROGRAM_EXAM')
      await check(await startProgramExam(request({ examId: exam.id })), 'start second semester exam attempt')
      const passedExam = await check(await submitProgramExam(request({ examId: exam.id, answers: [{ questionId: examQ, selectedOption: 0 }] })), 'pass semester exam after appeal')
      expect(passedExam.passed).toBe(true)
      await approve(passedExam.attemptId, 'PROGRAM_EXAM')
      if (semester === 1) {
        actor = admin
        await check(await approveSemester(request({ enrollmentId, semester })), 'admin cannot close without student raise', 409)
        actor = learner
        const decision = await check(await progress(request(raiseInput)), 'student raises semester')
        expect(decision.decision.status).toBe('RAISED')
      } else {
        const decision = await db.semesterDecision.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId, semester } } })
        expect(decision).toMatchObject({ status: 'RAISED', raiseSource: 'STUDENT' })
      }
      // Read the same bell endpoint as each authenticated recipient. A
      // repeat click may not generate a second notice or leak to a peer.
      const { GET: readNotifications } = await import('@/app/api/notifications/route')
      const raiseNotices = async () => (await check(await readNotifications(
        new NextRequest('https://academy.test/api/notifications?take=100'),
      ), 'read notification bell')).notifications.filter((n: { type: string; body: string }) =>
        n.type === 'SEMESTER_RESULT_RAISED' && n.body.includes(learner.name)
        && n.body.includes('الفصل ' + semester + ' '))
      actor = learner
      await check(await progress(request(raiseInput)), 'repeat semester raise')
      actor = admin
      expect(await raiseNotices()).toMatchObject([{
        link: '/?view=admin&tab=certs&semesterReview=' + enrollmentId + ':' + semester, read: false,
      }])
      actor = supervisor
      expect(await raiseNotices()).toMatchObject([{ link: 'supervisor', read: false }])
      actor = outsider
      expect(await raiseNotices()).toEqual([])
      actor = admin
      await check(await approveSemester(request({ enrollmentId, semester, note: 'اعتماد المعدل المحتسب من درجات فعلية' })), 'admin approves computed semester result')
      const state = await db.enrollmentSemesterState.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId, semester } } })
      expect(state.status).toBe('CLOSED')
      expect(state.approvedScore).toBeGreaterThan(50)
      expect((await db.semesterDecision.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId, semester } } })).status).toBe('DECIDED')
      actor = learner
      await check(await unitDetail(quiz.id), 'closed semester cannot reopen through ordinary exam start', 403)
      if (semester === 1) console.log('PLATFORM 3/6: first semester coursework, failed exams, appeal, retry and formal closure')
      else console.log('PLATFORM 4/6: second semester opened only after first decision and full payment, then closed')
    }
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('ACTIVE')
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    expect((await check(await studentView(), 'eligible student')).thesisGate.open).toBe(true)
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId)).toBe(true)
    expect(await reconcileThesisEligibilityForEnrollment(db, enrollmentId)).toBe(true)
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-eligible:' + enrollmentId + ':' } } })).toBe(3)
    console.log('PLATFORM 5/6: canonical academic and research eligibility without forged grades')
    console.log('JOURNEY 1/8: actual academic eligibility and deduplicated notices')
    // Title choice and approval are real student/staff endpoint calls.
    const proposed = (await check(await proposal(), 'student title')).request
    ownedIds.add(proposed.id)
    actor = outsider
    await check(await titleAction(request({ action: 'REVIEW', requestId: proposed.id, status: 'APPROVED' })), 'foreign supervisor cannot approve', 403)
    actor = admin
    await check(await titleAction(request({ action: 'REVIEW', requestId: proposed.id, status: 'APPROVED' })), 'approve title')
    expect((await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: proposed.id } })).status).toBe('APPROVED')
    actor = learner
    const plan = (planVersion: number, text: string) => submitThesis(request({ admissionId, title, abstract: text,
      stage: 'PLAN', topicRequestId: proposed.id, planVersion }))
    thesisId = (await check(await plan(0, abstract), 'submit plan')).thesis.id
    ownedIds.add(thesisId)
    actor = admin
    await check(await decide(request({ id: thesisId, action: 'REQUEST_PLAN_REVISION', planVersion: 1, reviewNote: 'حدد معايير العينة والتحليل.' })), 'request plan revision')
    actor = learner
    await check(await plan(0, abstract), 'reject stale plan', 409)
    const revised = (await check(await plan(1, abstract + ' تشمل العينة ثلاثين مؤسسة.'), 'resubmit plan')).thesis
    actor = admin
    await check(await decide(request({ id: thesisId, action: 'APPROVE_PLAN', planVersion: revised.planVersion, reviewNote: 'اعتماد الخطة المعدلة.' })), 'approve revised plan')
    expect(await db.thesisPlanRevision.count({ where: { thesisId } })).toBe(2)
    console.log('JOURNEY 2/8: title and versioned plan approval')
    // A real two-page PDF is uploaded through the chunk routes; only the
    // external storage adapter and AI model responses are test doubles.
    const pdf = await PDFDocument.create()
    for (let page = 1; page <= 2; page++) {
      const p = pdf.addPage()
      for (let line = 0; line < 10; line++) {
        p.drawText('Research evidence page ' + page + ' line ' + line + ': governance, methodology and results.', { x: 40, y: 750 - line * 24, size: 10 })
      }
    }
    const bytes = await pdf.save()
    function draftUpload(complete = false) {
      const data = new FormData()
      Object.entries({ thesisId, uploadId: id + '-draft', total: '1', index: '0', planVersion: String(revised.planVersion),
        titleRevision: '0', fileName: 'draft-fixture-' + id + '.pdf', studentNote: 'مسودة بحث أولى' }).forEach(([key, value]) => data.set(key, value))
      if (complete) data.set('complete', '1')
      else data.set('chunk', new File([new Uint8Array(bytes)], 'draft.pdf', { type: 'application/pdf' }))
      return uploadDraftChunk(new NextRequest('https://academy.test/api/thesis/drafts/upload-chunk', { method: 'POST', body: data }))
    }
    actor = learner
    await check(await draftUpload(), 'upload draft chunk')
    const draft = (await check(await draftUpload(true), 'finish draft')).draft
    ownedIds.add(draft.id)
    actor = supervisor
    await check(await reviewDraft(request({ thesisId, draftId: draft.id, version: draft.version, status: 'NEEDS_REVISION',
      note: 'يرجى توضيح تحليل النتائج قبل النسخة النهائية.' })), 'supervisor reviews draft')
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).fileVersion).toBe(0)
    console.log('JOURNEY 3/8: draft upload and supervisor feedback')
    function finalUpload(version: number, complete = false) {
      const data = new FormData()
      Object.entries({ thesisId, uploadId: id + '-file-' + version, total: '1', index: '0', fileVersion: String(version),
        fileName: 'draft-fixture-' + id + '-final-' + version + '.pdf', mimeType: 'application/pdf' }).forEach(([key, value]) => data.set(key, value))
      if (complete) data.set('complete', '1')
      else data.set('chunk', new File([new Uint8Array(bytes)], 'research.pdf', { type: 'application/pdf' }))
      return upload(new NextRequest('https://academy.test/api/thesis/upload-chunk', { method: 'POST', body: data }))
    }
    const final = (fileVersion: number, suppliedTitle = title) => submitThesis(request({ admissionId, thesisId, title: suppliedTitle,
      abstract: revised.abstract, stage: 'FINAL', fileVersion }))
    const uploadAndProcess = async (previous: number) => {
      actor = learner
      await check(await finalUpload(previous), 'upload official chunk')
      const uploaded = (await check(await finalUpload(previous, true), 'finish official upload')).thesis
      expect(uploaded.fileVersion).toBe(previous + 1)
      fileBuffers.set(uploaded.fileStorageKey, Buffer.from(bytes))
      bufferKeys.add(uploaded.fileStorageKey)
      await check(await final(uploaded.fileVersion, title + ' تغيير غير معتمد'), 'reject unauthorized title change', 409)
      await check(await final(uploaded.fileVersion), 'submit official file')
      const processed = await runToTerminal(thesisId)
      expect(processed.extractionStatus).toBe('READY')
      expect(processed.extractionPagesDone).toBe(2)
      expect(processed.extractionTotalPages).toBe(2)
      expect(processed.digest).toMatchObject({ scientificReport: { fileVersion: previous + 1, sourceCoverage: { complete: true, total: 2, read: 2 } } })
      return processed
    }
    actor = learner
    await check(await final(0), 'final submission without file is blocked', 409)
    await uploadAndProcess(0)
    actor = supervisor
    await check(await review(request({ id: thesisId, fileVersion: 1, action: 'REQUEST_FINAL_REVISION', note: 'وسع تفسير النتائج وأعد رفع النسخة.' })), 'request final revision')
    actor = learner
    await check(await final(1), 'cannot resubmit unchanged file', 409)
    const processed = await uploadAndProcess(1)
    expect(processed.fileVersion).toBe(2)
    expect(await db.thesisFileVersion.count({ where: { thesisId, version: 1 } })).toBe(1)
    expect(processed.supervisorReadyVersion).toBeNull()
    console.log('JOURNEY 4/8: final PDF, full analysis, revision and version isolation')
    // Private committee preparation and explicit version-bound readiness.
    actor = supervisor
    const question = await check(await questionAction(request({ thesisId, fileVersion: 2, action: 'ADD',
      focus: 'المنهجية', question: 'كيف تبرر اختيار منهج البحث؟', expectedDiscussion: privateMarker })), 'add private question')
    ownedIds.add(question.id)
    await check(await questionAction(request({ thesisId, fileVersion: 2, action: 'REVIEW', questionId: question.id, status: 'APPROVED' })), 'approve committee question')
    actor = learner
    expect(JSON.stringify(await check(await studentView(), 'student research view'))).not.toContain(privateMarker)
    actor = admin
    const schedule = { id: thesisId, fileVersion: 2, action: 'SCHEDULE', defenseMode: 'ZOOM',
      defenseDate: new Date(Date.now() + 5 * 60000).toISOString(), committee: JSON.stringify([supervisor.name]), defenseMeetingUrl: 'https://zoom.us/j/12345678901' }
    await check(await decide(request(schedule)), 'scheduling before readiness', 409)
    actor = outsider
    await check(await review(request({ id: thesisId, fileVersion: 2, action: 'READY' })), 'foreign readiness refused', 409)
    actor = supervisor
    await check(await review(request({ id: thesisId, fileVersion: 1, action: 'READY' })), 'stale readiness refused', 409)
    await check(await review(request({ id: thesisId, fileVersion: 2, action: 'READY' })), 'approve actual version')
    actor = admin
    await check(await decide(request(schedule)), 'schedule external defense')
    const session = await db.defenseSession.findFirstOrThrow({ where: { thesisId } })
    ownedIds.add(session.id)
    expect(session).toMatchObject({ state: 'SCHEDULED', mode: 'ZOOM', fileVersion: 2 })
    await check(await configureDefenseCommittee(request({ sessionId: session.id, committeeRevision: 0,
      memberIds: [supervisor.id], chairUserId: supervisor.id, quorum: 1, reason: 'تعيين اللجنة البشرية الفعلية' })), 'configure committee')
    console.log('JOURNEY 5/8: scoped readiness, private questions and scheduled defense')
    const lifecycle = (action: string, lifecycleRevision: number, studentPresent = true) => defenseLifecycle(request({
      sessionId: session.id, action, committeeRevision: 1, lifecycleRevision, memberIds: [supervisor.id],
      studentPresent, reason: 'توثيق الحضور الفعلي', ...(action === 'END' ? { minutes: 'ناقشت اللجنة البشرية المنهج والنتائج دون مشاركة مناقش آلي.' } : {}),
    }))
    actor = learner
    await check(await lifecycle('START', 0), 'student cannot start committee session', 403)
    actor = supervisor
    await check(await lifecycle('START', 0, false), 'start without student attendance refused', 400)
    await check(await lifecycle('START', 0), 'human committee starts')
    await check(await lifecycle('END', 1), 'human committee completes')
    expect(await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })).toBe(2)
    const assessment = { sessionId: session.id, action: 'SUBMIT', requestId: id + '-assessment', committeeRevision: 1,
      lifecycleRevision: 2, confirmed: true, note: 'تقييم بشري مستقل', criteria: { methodology: 9.2, results: 9.2,
        contribution: 9.2, literature: 9.2, presentation: 9.2 } }
    await check(await evaluate(request(assessment)), 'submit human evaluation')
    actor = admin
    // A member who becomes inactive AFTER their authentic submission must
    // not lose that evidence or be replaced by an invented mark.
    const originalEvaluation = await db.defenseMemberEvaluation.findFirstOrThrow({ where: { sessionId: session.id, userId: supervisor.id } })
    const priorSupervisor = await db.user.findUniqueOrThrow({ where: { id: supervisor.id }, select: { status: true } })
    const resultInput = { id: thesisId, action: 'RESULT', fileVersion: 2, sessionId: session.id,
      passed: true, resultScore: 92, writtenScore: 74, reviewNote: 'اعتماد نتيجة اللجنة البشرية.' }
    try {
      await db.user.update({ where: { id: supervisor.id }, data: { status: 'DISABLED' } })
      await check(await evaluate(request({ ...assessment, action: 'APPROVE', requestId: id + '-approve', expectedScore: 92 })), 'approve existing historical committee evidence')
      expect(await db.defenseMemberEvaluation.findUniqueOrThrow({ where: { id: originalEvaluation.id } })).toEqual(originalEvaluation)
      const beforeResult = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })
      await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'SUSPENDED' } })
      try {
        await check(await decide(request(resultInput)), 'inactive registration cannot receive result', 409)
        expect(await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).toEqual(beforeResult)
      } finally {
        await db.enrollment.update({ where: { id: enrollmentId }, data: { status: 'ACTIVE' } })
      }
      await check(await decide(request(resultInput)), 'approve final result from unchanged authentic committee marks')
    } finally {
      await db.user.update({ where: { id: supervisor.id }, data: priorSupervisor })
    }
    const result = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })
    expect(result).toMatchObject({ status: 'RESULT_APPROVED', passed: true, writtenScore: 74, resultScore: 92, aiScore: null })
    expect(await thesisScores(db, learner.id, admissionId, id)).toEqual({ research: 74, defense: 92 })
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).state).toBe('COMPLETED')
    console.log('JOURNEY 6/8: human attendance, evaluation and distinct written/defense marks')
    // Real automatic graduation registration, administrative approval and
    // issuance with its independent fresh eligibility check.
    const grade = await calculateFinalGrade({ userId: learner.id, programId: id, admissionId, client: db })
    expect(grade.earnedScore).toBeGreaterThan(50)
    const graduation = await db.graduationRequest.findUniqueOrThrow({ where: { enrollmentId } })
    ownedIds.add(graduation.id)
    expect(graduation).toMatchObject({ ready: true, status: 'PENDING' })
    expect(graduation.score).toBe(grade.score ?? grade.earnedScore)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    expect((await completeEnrollmentIfEligible(scope)).code).toBe('ADMIN_GRADUATION_APPROVAL_REQUIRED')
    await check(await graduate(request({ action: 'APPROVE', requestId: graduation.id, note: 'اعتماد معاملة رحلة الاختبار.' })), 'administrative graduation approval')
    console.log('JOURNEY 7/8: actual cumulative grade and graduation approval')
    const { POST: issueCertificate } = await import('@/app/api/admin/certificates/route')
    const issued = await check(await issueCertificate(request(scope)), 'issue real certificate through admin API')
    expect(issued.ok).toBe(true)
    expect(issued.certificate).toMatchObject({ userId: learner.id, admissionId, enrollmentId, type: 'PROGRAM_COMPLETION' })
    expect(issued.certificate.qrToken).toBeTruthy()
    ownedIds.add(issued.certificate.id)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('COMPLETED')
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('CERTIFIED')
    expect((await db.graduationRequest.findUniqueOrThrow({ where: { enrollmentId } })).status).toBe('ISSUED')
    const repeated = await check(await issueCertificate(request(scope)), 'repeat certificate request')
    expect(repeated.certificate.id).toBe(issued.certificate.id)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(1)
    await check(await decide(request({ id: thesisId, action: 'RESULT', fileVersion: 2, sessionId: session.id,
      passed: false, resultScore: 0, writtenScore: 0 })), 'issued result cannot be rewritten', 409)
    expect(JSON.parse(JSON.stringify(await db.certificate.findUniqueOrThrow({ where: { id: issued.certificate.id } })))).toEqual(issued.certificate)
    const { GET: verifyCertificate } = await import('@/app/api/certificates/verify/route')
    const verification = await check(await verifyCertificate(new NextRequest('https://academy.test/api/certificates/verify?token=' + encodeURIComponent(issued.certificate.qrToken))), 'public QR verification')
    expect(verification.valid).toBe(true)
    // Restore the SAME award, with its original QR and official grade.
    // An unrelated unpaid invoice carrying another application ID must not
    // block restoration merely because it also references this enrollment.
    const { PATCH: changeCertificate } = await import('@/app/api/admin/certificates/route')
    const awardId = issued.certificate.id
    const originalAward = await db.certificate.findUniqueOrThrow({ where: { id: awardId } })
    const historicalEnrollment = await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })
    const historicalAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })
    const otherAdmissionId = id + '-unrelated-admission'
    await db.admissionApplication.create({ data: {
      id: otherAdmissionId, reference: otherAdmissionId, userId: learner.id, programId: id,
      program: historicalAdmission.program, fullName: learner.name, phone: '123', country: 'PS',
      education: 'MASTER', email, status: 'REJECTED',
    } })
    const unrelatedPayment = { id: id + '-unrelated-invoice', invoiceNo: id + '-unrelated-invoice', userId: learner.id,
      admissionId: otherAdmissionId, enrollmentId, purpose: 'OTHER', description: 'Synthetic unrelated invoice', amount: 17, amountCents: 1700, status: 'UNPAID' }
    await db.payment.create({ data: unrelatedPayment })
    const publicAward = () => verifyCertificate(new NextRequest('https://academy.test/api/certificates/verify?token=' + encodeURIComponent(originalAward.qrToken)))
    expect((await check(await publicAward(), 'unrelated invoice does not invalidate public QR')).valid).toBe(true)
    const enrollmentPayment = await db.payment.create({ data: { ...unrelatedPayment, id: id + '-unassigned-unpaid',
      invoiceNo: id + '-unassigned-unpaid', admissionId: null, description: 'Synthetic unassigned enrollment invoice' } })
    expect((await check(await publicAward(), 'unassigned enrollment invoice still blocks verification')).valid).toBe(false)
    await db.payment.delete({ where: { id: enrollmentPayment.id } })
    const linkedPayment = await db.payment.create({ data: { ...unrelatedPayment, id: id + '-linked-unpaid',
      invoiceNo: id + '-linked-unpaid', admissionId, description: 'Synthetic linked unpaid invoice' } })
    expect((await check(await publicAward(), 'linked unpaid invoice still blocks verification')).valid).toBe(false)
    await check(await changeCertificate(request({ id: awardId, reason: 'إيقاف تجريبي معزول' })), 'revoke fixture award')
    const restore = () => changeCertificate(request({ id: awardId, action: 'restore', reason: 'استرداد تجريبي موثق' }))
    await check(await restore(), 'linked unpaid invoice prevents restoration', 409)
    expect((await db.certificate.findUniqueOrThrow({ where: { id: awardId } })).valid).toBe(false)
    await db.payment.delete({ where: { id: linkedPayment.id } })
    const restored = await check(await restore(), 'unrelated invoice does not block historical award restoration')
    expect(restored.certificate).toMatchObject({ id: awardId, serial: originalAward.serial, qrToken: originalAward.qrToken, grade: originalAward.grade, valid: true })
    expect(await db.certificate.findUniqueOrThrow({ where: { id: awardId } })).toEqual(originalAward)
    expect(await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).toEqual(historicalEnrollment)
    expect(await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).toEqual(historicalAdmission)
    expect((await db.payment.findUniqueOrThrow({ where: { id: unrelatedPayment.id } })).status).toBe('UNPAID')
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(1)
    expect(await db.auditLog.count({ where: { entityId: awardId, action: 'RESTORE_CERTIFICATE' } })).toBe(1)
    const restoredVerification = await check(await verifyCertificate(new NextRequest('https://academy.test/api/certificates/verify?token=' + encodeURIComponent(originalAward.qrToken))), 'original QR still verifies after restore')
    expect(restoredVerification.valid).toBe(true)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).certificateNo).toBe(issued.certificate.serial)
    actor = learner
    await check(await progress(request({ programId: id, unitId: curriculum[0].unit.id })), 'graduate cannot edit study progress', 403)
    actor = admin
    console.log('JOURNEY 8/8: certificate issued once, QR identity and immutable result')
    console.log('PLATFORM 6/6: same student completed research, defense, graduation and QR certificate')
  } finally {
    // Unique synthetic identifiers, never a bulk database reset.
    realAuthJourney = false
    realGraduationScope = ''
    realGraduationIds.clear()
    actor = student
    journeyCookies.clear()
    verificationLink = ''
    if (savedAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL
    else process.env.NEXT_PUBLIC_APP_URL = savedAppUrl
    for (const key of bufferKeys) fileBuffers.delete(key)
    const ownedStudent = await db.user.findUnique({ where: { email } })
    if (ownedStudent) {
      const admissions = await db.admissionApplication.findMany({ where: { programId: id, userId: ownedStudent.id }, select: { id: true } })
      const enrollments = await db.enrollment.findMany({ where: { programId: id, userId: ownedStudent.id }, select: { id: true } })
      const admissionIds = admissions.map(a => a.id), enrollmentIds = enrollments.map(e => e.id)
      const theses = await db.thesisSubmission.findMany({ where: { admissionId: { in: admissionIds }, userId: ownedStudent.id }, select: { id: true } })
      const thesisIds = theses.map(t => t.id)
      const payments = await db.payment.findMany({ where: { admissionId: { in: admissionIds }, userId: ownedStudent.id }, select: { id: true } })
      const paymentIds = payments.map(p => p.id)
      const relatedIds = [...ownedIds, ownedStudent.id, ...admissionIds, ...enrollmentIds, ...thesisIds, ...paymentIds]
      for (const row of await db.defenseSession.findMany({ where: { thesisId: { in: thesisIds } }, select: { id: true } })) relatedIds.push(row.id)
      for (const row of await db.thesisDraft.findMany({ where: { thesisId: { in: thesisIds } }, select: { id: true } })) relatedIds.push(row.id)
      await db.notificationOutbox.deleteMany({ where: { OR: [{ recipientUserId: ownedStudent.id }, ...relatedIds.map(key => ({ idempotencyKey: { contains: key } }))] } })
      await db.auditLog.deleteMany({ where: { OR: [{ actorId: ownedStudent.id }, { entityId: { in: relatedIds } }] } })
      await db.notification.deleteMany({ where: { body: { contains: learner.name } } })
      await db.certificate.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.graduationRequest.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.thesisSubmission.deleteMany({ where: { id: { in: thesisIds }, userId: ownedStudent.id } })
      await db.thesisTopicRequest.deleteMany({ where: { admissionId: { in: admissionIds }, userId: ownedStudent.id } })
      await db.payment.deleteMany({ where: { id: { in: paymentIds }, userId: ownedStudent.id } })
      await db.tuitionInstallmentAppeal.deleteMany({ where: { admissionId: { in: admissionIds }, userId: ownedStudent.id } })
      await db.gradeApproval.deleteMany({ where: { userId: ownedStudent.id, programId: id } })
      await db.examAttempt.deleteMany({ where: { userId: ownedStudent.id } })
      await db.programExamAttempt.deleteMany({ where: { userId: ownedStudent.id } })
      await db.semesterDecision.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.semesterResultApproval.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.enrollment.deleteMany({ where: { id: { in: enrollmentIds }, userId: ownedStudent.id } })
      await db.admissionApplication.deleteMany({ where: { id: { in: admissionIds }, userId: ownedStudent.id } })
      await db.user.deleteMany({ where: { id: ownedStudent.id, email } })
    }
    await db.program.deleteMany({ where: { id, slug: id } })
  }
}, 120000)
