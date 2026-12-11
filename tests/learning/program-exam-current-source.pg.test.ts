import { afterAll, expect, mock, test } from 'bun:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const pg = url ? test : test.skip
const tag = 'program-exam-current-source-' + crypto.randomUUID()
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: tag + '-admin', name: 'QA test' }) }))
let sent = 0
mock.module('@/lib/notify', () => ({
  audit: async () => {},
  notify: async () => { sent++; throw Error('No notifications allowed') },
}))
mock.module('@/lib/mailer', () => ({
  emailExamPublished: async () => { sent++; throw Error('No email allowed') },
}))
mock.module('@/lib/settings', () => ({ getSetting: async () => undefined }))

mock.module('@/lib/question-bank-job', () => ({
  ensureQuestionBankGenerationJob: async () => { throw Error('Unexpected bank queue fixture call') },
  runQuestionBankGenerationJobStep: async () => { throw Error('Unexpected bank worker fixture call') },
}))
let providerCalls = 0
mock.module('@/lib/text-ai', () => ({
  textAiCompleteJson: async () => { providerCalls++; throw Error('No provider calls allowed') },
}))
const { advanceProgramExamFromVerifiedBank } = await import('@/lib/program-exam-assembly')
const { POST: publish } = await import('@/app/api/admin/program-exam-questions/route')
afterAll(async () => {
  if (url) await db.program.deleteMany({ where: { id: { startsWith: tag } } })
  await db.$disconnect()
})

type SourceCase = 'current' | 'legacy' | 'link' | 'replaced'
const excerpt = 'يخصص النظام المحاسبي المعتمد في هذا المثال مخصصات مستقلة للأصول المتداولة، وتتم مراجعتها في نهاية كل فترة مالية قبل اعتماد التقارير التفصيلية.'
async function fixture(sourceCase: SourceCase, status = 'GENERATING', label = '') {
  const programId = tag + '-' + sourceCase + '-' + status + label
  const bookId = programId + '-book', unitId = programId + '-unit', examId = programId + '-exam'
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج اختبار معزول', description: 'Isolated', category: 'DIPLOMA' } })
  await db.book.create({ data: { id: bookId, programId, title: 'كتاب المثال',
    progressiveSourceRevision: sourceCase === 'legacy' ? null : 'old-revision',
    progressiveSourceKind: sourceCase === 'legacy' ? null : 'FILE',
  } })
  await db.unit.create({ data: { id: unitId, programId, title: 'وحدة من الكتاب', order: 1, content: '[]', status: 'APPROVED',
    sourceBookId: bookId, chunkStartIndex: 0, chunkEndIndex: 0,
  } })
  const chunk = await db.bookChunk.create({ data: { bookId, programId, index: 0, pageStart: 1, pageEnd: 1,
    text: excerpt, charCount: excerpt.length, textProvenance: 'NATIVE_TEXT', contentHash: 'fixture', status: 'ANALYZED',
  } })
  const source = await db.bookKnowledgeItem.create({ data: { programId, bookId, kbVersion: 2,
    title: 'عنصر من مصدر مثبت', summary: excerpt, chunkId: chunk.id, excerpt,
  } })
  const types = [
    ...Array<string>(36).fill('MCQ'), ...Array<string>(20).fill('TF'),
    ...Array<string>(18).fill('SHORT'), ...Array<string>(6).fill('ESSAY'),
  ]
  const bankRows = types.map((type, i) => ({
    id: programId + '-bank-' + i, programId, bookId, unitId, knowledgeItemId: source.id,
    type, text: 'سؤال اصطناعي ' + i, status: 'APPROVED', cognitiveSkill: 'ANALYZE', difficulty: 'MEDIUM',
    sourceEvidence: excerpt, sourceBookTitle: 'كتاب المثال', sourceLocator: 'ص 1',
    correctRationale: 'تطبيق من المثال', distractorRationales: '["تفسير خيار بديل"]', qualityFlags: '["SOURCE_GROUNDED"]',
  }))
  await db.questionBankItem.createMany({ data: bankRows })
  await db.programExam.create({ data: { id: examId, programId, title: 'امتحان اصطناعي', status, totalPoints: 160 } })
  await db.programQuestion.createMany({ data: bankRows.map((item, index) => ({
    id: examId + '-row-' + index, examId, order: index + 1, type: item.type, text: item.text,
    status: 'PENDING_REVIEW', knowledgeItemId: item.knowledgeItemId,
    sourceEvidence: item.sourceEvidence, sourceBookTitle: item.sourceBookTitle, sourceLocator: item.sourceLocator,
    cognitiveSkill: item.cognitiveSkill, difficulty: item.difficulty,
    correctRationale: item.correctRationale, distractorRationales: item.distractorRationales,
    modelAnswer: 'إجابة توضيحية للاختبار المعزول',
    options: item.type === 'MCQ' ? '["أ","ب","ج","د"]' : item.type === 'TF' ? '["صح","خطأ"]' : null,
    correctAnswer: item.type === 'MCQ' || item.type === 'TF' ? '0' : null,
    qualityFlags: JSON.stringify(['SOURCE_GROUNDED', 'QUESTION_BANK_ITEM_ID:' + item.id]),
  })) })
  if (sourceCase === 'link' || sourceCase === 'replaced') {
    await db.$transaction(async tx => {
      await tx.book.update({ where: { id: bookId }, data: {
        progressiveSourceRevision: 'new-revision',
        progressiveSourceKind: sourceCase === 'link' ? 'LINK' : 'FILE',
      } })
      if (sourceCase === 'replaced') {
        await tx.bookKnowledgeItem.delete({ where: { id: source.id } })
        await tx.bookChunk.delete({ where: { id: chunk.id } })
      }
    })
  }
  return { examId, programId, bookId }
}

const questions = (examId: string) => db.programQuestion.findMany({ where: { examId }, orderBy: { order: 'asc' } })
for (const sourceCase of ['link', 'replaced'] as const) {
  pg(`a generating program exam pauses when already-inserted questions refer to a ${sourceCase} old source`, async () => {
    const { examId, programId } = await fixture(sourceCase)
    const before = await questions(examId)
    const bank = await db.questionBankItem.findMany({ where: { programId }, orderBy: { id: 'asc' } })
    const result = await advanceProgramExamFromVerifiedBank(examId)
    expect(result).toMatchObject({ status: 'PAUSED', done: false, inserted: 0, questionCount: 80 })
    expect((await db.programExam.findUniqueOrThrow({ where: { id: examId } })).status).toBe('PAUSED')
    expect(await questions(examId)).toEqual(before)
    expect(await db.questionBankItem.findMany({ where: { programId }, orderBy: { id: 'asc' } })).toEqual(bank)
    expect(providerCalls).toBe(0)
  })
}
for (const sourceCase of ['legacy', 'current'] as const) {
  pg(`a generating program exam still advances with ${sourceCase} valid questions`, async () => {
    const { examId } = await fixture(sourceCase)
    const before = await questions(examId)
    expect(await advanceProgramExamFromVerifiedBank(examId)).toMatchObject({ status: 'REVIEW', done: true, inserted: 0 })
    expect(await questions(examId)).toEqual(before)
    expect(providerCalls).toBe(0)
  })
}

async function waitForBookShareLock() {
  let blocked = false
  const end = Date.now() + 2500
  while (!blocked && Date.now() < end) {
    const rows = await db.$queryRaw<Array<{ blocked: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
        AND wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM "Book"%ORDER BY id FOR SHARE%'
      ) AS blocked
    `
    blocked = Boolean(rows[0]?.blocked)
    if (!blocked) await delay(15)
  }
  return blocked
}

pg('completion rechecks the source after a concurrent link update releases its lock', async () => {
  const { examId, bookId } = await fixture('current', 'GENERATING', '-race')
  const before = await questions(examId)
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const switchSource = db.$transaction(async tx => {
    await tx.book.update({ where: { id: bookId }, data: {
      progressiveSourceRevision: 'concurrent-link-revision', progressiveSourceKind: 'LINK',
    } })
    ready.resolve()
    await release.promise
  }, { timeout: 10_000 })
  await Promise.race([ready.promise, switchSource])
  const complete = advanceProgramExamFromVerifiedBank(examId)
  // Capture both promises promptly so cleanup remains reliable on assertion failure.
  const outcome = complete.then(result => ({ result }), error => ({ error }))
  try {
    expect(await waitForBookShareLock()).toBe(true)
  } finally {
    release.resolve()
    await switchSource
    await outcome
  }
  const actual = await outcome
  if ('error' in actual) throw actual.error
  expect(actual.result).toMatchObject({ status: 'PAUSED', done: false, inserted: 0 })
  expect(actual.result.errorNote).toContain('80 من الأسئلة')
  expect(await questions(examId)).toEqual(before)
  expect(providerCalls).toBe(0)
})

pg('an already ready program exam is not changed by the generation worker', async () => {
  const { examId } = await fixture('link', 'READY')
  const before = await questions(examId)
  await expect(advanceProgramExamFromVerifiedBank(examId)).rejects.toThrow('EXAM_IMMUTABLE')
  expect(await questions(examId)).toEqual(before)
  expect((await db.programExam.findUniqueOrThrow({ where: { id: examId } })).status).toBe('READY')
})

const approveDraft = (examId: string) => publish(new NextRequest('http://localhost/api/admin/program-exam-questions', {
  method: 'POST', body: JSON.stringify({ action: 'APPROVE_ALL', examId }),
}))

pg('administrator publication keeps a draft with replaced book sources unpublished', async () => {
  const { examId } = await fixture('replaced', 'REVIEW')
  const before = await questions(examId)
  const response = await approveDraft(examId)
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ code: 'PROGRAM_EXAM_BOOK_SOURCE_CHANGED' })
  expect(await questions(examId)).toEqual(before)
  expect((await db.programExam.findUniqueOrThrow({ where: { id: examId } })).status).toBe('REVIEW')
  expect(sent).toBe(0)
})

for (const sourceCase of ['current', 'legacy'] as const) {
  pg(`administrator publication still accepts a ${sourceCase} complete draft`, async () => {
    const { examId } = await fixture(sourceCase, 'REVIEW')
    const response = await approveDraft(examId)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, published: 80, notified: 0 })
    expect((await db.programExam.findUniqueOrThrow({ where: { id: examId } })).status).toBe('READY')
    expect(sent).toBe(0)
  })
}


pg('if saving the published exam fails, matching draft questions all stay unapproved', async () => {
  const { examId } = await fixture('current', 'REVIEW', '-rollback')
  const before = await questions(examId)
  // A local PostgreSQL-only fault, scoped to this generated fixture ID.
  if (!/^[\w-]+$/.test(examId)) throw Error('Unexpected fixture id')
  await db.$executeRawUnsafe(`ALTER TABLE "ProgramExam" ADD CONSTRAINT "program_exam_promotion_fixture_fault" CHECK (id <> '${examId}' OR status <> 'READY')`)
  try {
    const response = await approveDraft(examId)
    expect(response.status).toBe(500)
    expect(await questions(examId)).toEqual(before)
    expect((await db.programExam.findUniqueOrThrow({ where: { id: examId } })).status).toBe('REVIEW')
    expect(sent).toBe(0)
  } finally {
    await db.$executeRaw`ALTER TABLE "ProgramExam" DROP CONSTRAINT "program_exam_promotion_fixture_fault"`
  }
})


pg('administrator publication waits on a concurrent book switch before marking questions ready', async () => {
  const { examId, bookId } = await fixture('current', 'REVIEW', '-publish-race')
  const before = await questions(examId)
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const switchSource = db.$transaction(async tx => {
    await tx.book.update({ where: { id: bookId }, data: {
      progressiveSourceRevision: 'concurrent-before-approval', progressiveSourceKind: 'LINK',
    } })
    ready.resolve()
    await release.promise
  }, { timeout: 10_000 })
  await Promise.race([ready.promise, switchSource])
  const outcome = approveDraft(examId).then(response => ({ response }), error => ({ error }))
  try {
    expect(await waitForBookShareLock()).toBe(true)
  } finally {
    release.resolve()
    await switchSource
    await outcome
  }
  const result = await outcome
  if ('error' in result) throw result.error
  expect(result.response.status).toBe(409)
  expect(await result.response.json()).toMatchObject({ code: 'PROGRAM_EXAM_BOOK_SOURCE_CHANGED' })
  expect(await questions(examId)).toEqual(before)
  expect(sent).toBe(0)
})
