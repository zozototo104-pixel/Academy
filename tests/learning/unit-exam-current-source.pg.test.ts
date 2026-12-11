import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

const serverModule = { ...await import('next/server') }
const { NextRequest } = serverModule
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw new Error('Dedicated local flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const pg = url ? test : test.skip
const tag = 'unit-exam-current-source-' + crypto.randomUUID()
let queued = 0
mock.module('next/server', () => ({ ...serverModule, after: () => {} }))
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: tag + '-admin', name: 'QA admin', role: 'ADMIN' }) }))
mock.module('@/lib/notify', () => ({ audit: async () => {} }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => key === 'UNIT_MIN_KNOWLEDGE_ITEMS' ? '1' : '50' }))
mock.module('@/lib/question-bank-job', () => ({
  ensureQuestionBankGenerationJob: async ({ requested }: { requested: number }) => {
    queued++
    return { id: 'isolated-queued', status: 'QUEUED', saved: 0, requested }
  },
  runQuestionBankGenerationJobStepsUntil: async () => { throw Error('Provider work is forbidden in this fixture') },
}))
const { POST } = await import('@/app/api/admin/unit-exams/generate/route')
const request = (programId: string, unitId: string) => POST(new NextRequest('http://localhost/api/admin/unit-exams/generate', {
  method: 'POST', body: JSON.stringify({
    programId, unitId, count: 5, overrideCognitivePolicy: true, overrideReason: 'مراجعة إصطناعية لهذا الاختبار المعزول',
  }),
}))
afterAll(async () => {
  if (url) await db.program.deleteMany({ where: { id: { startsWith: tag } } })
  await db.$disconnect()
})

async function fixture(kind: 'FILE' | 'LINK') {
  const programId = tag + '-' + kind, bookId = programId + '-book', unitId = programId + '-unit'
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج اختبار', description: 'QA Fixture', category: 'DIPLOMA' } })
  await db.book.create({ data: { id: bookId, programId, title: 'كتاب للاختبار', progressiveSourceRevision: programId + '-source',
    progressiveSourceKind: kind, fileName: 'book.pdf', storageKey: 'qa/old-file',
  } })
  const unit = await db.unit.create({ data: { id: unitId, programId, title: 'وحدة اختبار مصدر الامتحان', order: 1, content: '[]',
    status: 'APPROVED', sourceBookId: bookId, chunkStartIndex: 0, chunkEndIndex: 0,
  } })
  const chunk = await db.bookChunk.create({ data: {
    bookId, programId, index: 0, pageStart: 1, pageEnd: 1, text: 'مقتطف اختبار ثابت.',
    charCount: 18, textProvenance: 'NATIVE_TEXT', contentHash: 'test-only-hash', status: 'ANALYZED',
  } })
  const source = await db.bookKnowledgeItem.create({ data: {
    programId, bookId, kbVersion: 2, title: 'بند اختبار المصدر المعتمد', summary: 'ملخص اصطناعي لا يعتمد عليه في برنامج واقعي.',
    chunkId: chunk.id, excerpt: 'دليل اختبار محفوظ من المصدر المباشر.',
  } })
  await db.questionBankItem.createMany({data: ['APPLY','ANALYZE','EVALUATE','CREATE','UNDERSTAND'].map((cognitiveSkill, index) => ({
    id: programId+'-q-'+index, programId, unitId, bookId, knowledgeItemId: source.id, cognitiveSkill, type: 'TF',
    correctAnswer: '0', text: 'سؤال اختبار معتمد من البند '+index, qualityFlags: '["SOURCE_GROUNDED"]',
    status: 'APPROVED', sourceEvidence: source.excerpt,
  }))})
  return { programId, unit, source }
}

pg('a new unit exam does not reuse old approved bank items after a switch to a scoped link', async () => {
  const { programId, unit } = await fixture('LINK')
  const before = await db.questionBankItem.findMany({where:{unitId:unit.id},orderBy:{id:'asc'}})
  const countBefore = queued
  const response = await request(programId, unit.id)
  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({approvedQuestions:0,currentQuestions:0,knowledgeItems:0})
  expect(queued).toBe(countBefore+1)
  expect(await db.exam.count({where:{unitId:unit.id}})).toBe(0)
  expect(await db.questionBankItem.findMany({where:{unitId:unit.id},orderBy:{id:'asc'}})).toEqual(before)
})

pg('approved questions from the current file still build a new unit exam', async () => {
  const { programId, unit, source } = await fixture('FILE')
  const countBefore = queued
  const response = await request(programId, unit.id)
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result).toMatchObject({ok:true,reviewRequired:false,currentQuestions:5})
  const questions = await db.question.findMany({where:{examId:result.exam.id}})
  expect(questions).toHaveLength(5)
  expect(questions.map(q => q.knowledgeItemId)).toEqual(Array(5).fill(source.id))
  expect(queued).toBe(countBefore)
})
