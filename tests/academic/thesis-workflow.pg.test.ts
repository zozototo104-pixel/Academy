import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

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
let summarize = async () => 'ملخص النص'
mock.module('@/lib/db', () => ({ db }))
const authExports = { ...await import('@/lib/auth') }
mock.module('@/lib/auth', () => ({ ...authExports, requireUser: async () => actor, requireAdmin: async () => {
  if (actor !== admin) throw new Error('UNAUTHORIZED')
  return admin
} }))
const text_aiExports = { ...await import('@/lib/text-ai') }
mock.module('@/lib/text-ai', () => ({ ...text_aiExports, textAiComplete: () => summarize(), textAiCompleteJson: async () => '{"problem":"إشكالية النسخة","keyFindings":["نتيجة"]}' }))
const notifyExports = { ...await import('@/lib/notify') }
mock.module('@/lib/notify', () => ({ ...notifyExports, audit: async () => {}, notify: async () => {} }))
const mailerExports = { ...await import('@/lib/mailer') }
mock.module('@/lib/mailer', () => ({ ...mailerExports, emailDefenseScheduled: async () => {}, emailThesisFinalRevision: async () => {},
  emailThesisResultApproved: async () => {}, emailThesisPlanDecision: async () => {} }))
const enrollment_completionExports = { ...await import('@/lib/enrollment-completion') }
mock.module('@/lib/enrollment-completion', () => ({ ...enrollment_completionExports, registerGraduationRequest: async () => ({}) }))
const storageExports = { ...await import('@/lib/storage') }
mock.module('@/lib/storage', () => ({ ...storageExports, storeFileBuffer: async () => ({ key: 'thesis/' + prefix + '-new', provider: 'local', size: 10 }),
  getStorageDownloadPathForKey: (key: string) => '/api/files/' + key, deleteStoredFile: async () => true }))

const { processThesisStep } = await import('@/lib/thesis-processor')
const { POST: review } = await import('@/app/api/supervisor/thesis-decision/route')
const { PATCH: decide } = await import('@/app/api/admin/thesis/route')
const { POST: upload } = await import('@/app/api/thesis/upload-chunk/route')
const { thesisScores } = await import('@/lib/final-grade')
const { canAccessStorageKeyWithClient } = await import('@/lib/file-access-policy')

function request(body: object) {
  return new NextRequest('https://academy.test/api/test', { method: 'POST', body: JSON.stringify(body) })
}
beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [student, supervisor, outsider].map(u => ({ ...u, email: u.id + '@example.test', password: 'fixture' })) })
  await db.program.create({ data: { id: prefix, slug: prefix, titleAr: 'برنامج', category: 'MASTERS', description: 'اختبار' } })
  await db.admissionApplication.create({ data: { id: prefix, reference: prefix, userId: student.id, supervisorId: supervisor.id,
    programId: prefix, program: 'برنامج', fullName: student.name, phone: '123', country: 'PS', education: 'MASTER', email: student.id + '@example.test' } })
})
async function fixture(suffix: string) {
  return db.thesisSubmission.create({ data: { id: prefix + suffix, admissionId: prefix, userId: student.id,
    title: 'عنوان', abstract: 'ملخص', status: 'SUBMITTED', fileStorageKey: 'thesis/' + prefix + suffix,
    fileVersion: 1, fileName: 'research.pdf', extractionStatus: 'ANALYZING', extractionTotalPages: 1, extractionPagesDone: 1,
    chunks: { create: { index: 0, text: 'نص الاختبار' } } } })
}
afterAll(async () => {
  if (url) {
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: prefix } } })
    await db.thesisSubmission.deleteMany({ where: { userId: student.id } })
    await db.admissionApplication.deleteMany({ where: { id: prefix } })
    await db.program.deleteMany({ where: { id: prefix } })
    await db.user.deleteMany({ where: { id: { in: [student.id, supervisor.id, outsider.id] } } })
  }
  await db.$disconnect()
})

pgTest('report, scoped review, external scheduling and committee marks work without an AI examiner', async () => {
  const thesis = await fixture('-manual')
  const id = thesis.id
  await processThesisStep(id)
  await processThesisStep(id)
  const report = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  expect(report.extractionStatus).toBe('READY')
  expect(report.digest).toMatchObject({ problem: 'إشكالية النسخة' })
  expect(await db.notificationOutbox.count({ where: { recipientUserId: supervisor.id, kind: 'THESIS' } })).toBe(1)
  const decision = { id, fileVersion: 1, action: 'READY' }
  actor = admin
  const schedule = { id, fileVersion: 1, action: 'SCHEDULE', defenseDate: new Date().toISOString(), committee: '["عضو اللجنة"]', defenseMode: 'ZOOM' }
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
  expect((await decide(request({ ...schedule, defenseMeetingUrl: 'https://zoom.us/j/123' }))).status).toBe(200)
  expect((await decide(request({ ...result, fileVersion: 0 }))).status).toBe(409)
  expect((await decide(request({ id, action: 'REQUEST_FINAL_REVISION', fileVersion: 1, reviewNote: 'ملاحظة متأخرة' }))).status).toBe(409)
  expect((await decide(request({ ...result, writtenScore: null }))).status).toBe(400)
  expect((await decide(request(result))).status).toBe(200)
  expect((await decide(request(result))).status).toBe(409)
  const final = await db.thesisSubmission.findUniqueOrThrow({ where: { id } })
  expect(final).toMatchObject({ defenseStatus: 'COMPLETED', status: 'RESULT_APPROVED', aiScore: null, defenseMode: 'ZOOM' })
  const grades = () => thesisScores(db, student.id, prefix, prefix)
  expect(await grades()).toEqual({ research: 74, defense: 92 })
  await db.thesisSubmission.update({ where: { id }, data: { aiScore: 1 } })
  expect(await grades()).toEqual({ research: 74, defense: 92 })
  expect(await thesisScores(db, student.id, null, 'another-program')).toEqual({ research: null, defense: null })
})

pgTest('admin revision notes are version scoped and updating a note does not demand another upload', async () => {
  const thesis = await fixture('-admin-revision')
  actor = admin
  const decision = { id: thesis.id, action: 'REQUEST_FINAL_REVISION', fileVersion: 1, reviewNote: 'عدّل المنهجية' }
  expect((await decide(request({ ...decision, fileVersion: 0 }))).status).toBe(409)
  expect((await decide(request(decision))).status).toBe(200)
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
  }
  const current = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesis.id }, include: { versions: true, chunks: true } })
  expect(current).toMatchObject({ fileVersion: 2, extractionStatus: 'UPLOADED', digest: null, chunks: [] })
  expect(current.versions).toHaveLength(1)
  expect(current.versions[0]).toMatchObject({ version: 1, storageKey: thesis.fileStorageKey })
  expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, supervisor)).toBe(true)
  expect(await canAccessStorageKeyWithClient(db, thesis.fileStorageKey!, outsider)).toBe(false)
})
