import { expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

const url = process.env.RESEARCH_TEST_DB
const isolated = url && url === process.env.DATABASE_URL && new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci'
const pgTest = isolated ? test : test.skip

pgTest('typed router waits preserve the bank checkpoint across repeated cron rounds and allow real worker resumption', async () => {
  const db = new PrismaClient()
  mock.module('@/lib/db', () => ({ db }))
  const actualRouter = await import('../../src/lib/text-ai')
  const originalFetch = globalThis.fetch
  const id = 'qa-bank-wait-' + crypto.randomUUID()
  const jobId = id + '-job'
  const cursorKey = 'QUESTION_BANK_JOB_CURSOR:' + jobId
  const failureKey = 'QUESTION_BANK_JOB_FAILURES:' + jobId
  const traceKey = 'QUESTION_BANK_JOB_TRACE:' + jobId
  const source = 'تؤكد الحوكمة المؤسسية وضوح المسؤوليات والمساءلة وتوثيق القرارات لتحقيق الشفافية وتحسين جودة الخدمات.'
  const priorFailure = JSON.stringify({ lastError: 'TEXT_AI_RUN_TIMEOUT', count: 2 })
  const priorTrace = JSON.stringify({ generated: 1, saved: 1, verifierRejected: 0, rejected: 0, rejectionReasons: [] })
  const retryAt = new Date(Date.now() + 15 * 60_000).toISOString()
  let mode: 'wait' | 'success' | 'hard' | 'legacy' = 'wait'
  let calls = 0
  mock.module('@/lib/text-ai', () => ({ ...actualRouter,
    textAiCompleteJsonWithMetadata: async () => {
      calls++
      if (mode === 'wait') throw Object.assign(new Error('TEXT_AI_ROUTER: النموذج ينتظر'), { code: 'AI_AUTO_MODELS_COOLING_DOWN', retryAt, reasons: ['QUOTA'] })
      if (mode === 'hard') throw Object.assign(new Error('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:GENERATION'), { code: 'AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK' })
      if (mode === 'legacy') throw new Error('TEXT_AI_RUN_TIMEOUT')
      return { provider: 'GROQ', model: 'synthetic-model', text: JSON.stringify({ questions: [{ type: 'SHORT', text: 'كيف تدعم الحوكمة المؤسسية جودة الخدمات؟', sourceIndex: 1, sourceEvidence: source, cognitiveSkill: 'UNDERSTAND', difficulty: 'MEDIUM', modelAnswer: 'بوضوح المسؤوليات والمساءلة وتوثيق القرارات.' }] }) }
    },
  }))
  const router = await import('../../src/lib/question-bank-job')
  const readSetting = async (key: string) => (await db.setting.findUnique({ where: { key } }))?.value
  const current = () => db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: jobId } })
  const step = () => router.runQuestionBankGenerationJobStep(jobId)
  try {
    globalThis.fetch = mock(async () => { throw new Error('Unexpected network in isolated test') }) as any
    await db.program.create({ data: { id, slug: id, titleAr: 'اختبار انتظار معزول', description: 'Synthetic only', category: 'DIPLOMA' } })
    await db.bookKnowledgeItem.createMany({ data: Array.from({ length: 9 }, (_, i) => ({ id: id + '-source-' + i, programId: id, kbVersion: 2, title: 'المسؤولية والمساءلة ' + i, summary: source, excerpt: source, importance: 100 - i })) })
    await db.questionBankItem.create({ data: { id: id + '-saved', programId: id, knowledgeItemId: id + '-source-0', type: 'SHORT', text: 'ما مفهوم المساءلة الإدارية في المؤسسات؟', status: 'PENDING_REVIEW' } })
    const priorRow = await db.questionBankItem.findUniqueOrThrow({ where: { id: id + '-saved' } })
    await db.questionBankGenerationJob.create({ data: { id: jobId, programId: id, status: 'QUEUED', requested: 2, saved: 1, batchSize: 1, sourceScope: 'PROGRAM' } })
    await db.setting.createMany({ data: [{ key: cursorKey, value: '3' }, { key: failureKey, value: priorFailure }, { key: traceKey, value: priorTrace }] })
    for (let round = 0; round < 4; round++) {
      if (round) await db.questionBankGenerationJob.update({ where: { id: jobId }, data: { retryAt: new Date(Date.now() - 1000) } })
      const result = await step()
      expect(result).toMatchObject({ status: 'PAUSED', saved: 1, lockedUntil: null, finishedAt: null })
      expect(result?.retryAt?.getTime()).toBe(Date.parse(retryAt))
      expect(await readSetting(cursorKey)).toBe('3')
      expect(await readSetting(failureKey)).toBe(priorFailure)
      expect(await readSetting(traceKey)).toBe(priorTrace)
      expect(await db.questionBankItem.count({ where: { programId: id } })).toBe(1)
      expect(await db.questionBankItem.findUniqueOrThrow({ where: { id: id + '-saved' } })).toEqual(priorRow)
      expect(router.questionBankJobCanRunStep(await current())).toBe(false)
      const before = calls
      await step()
      expect(calls).toBe(before)
    }
    expect(calls).toBe(4)
    mode = 'success'
    await db.questionBankGenerationJob.update({ where: { id: jobId }, data: { retryAt: new Date(Date.now() - 1000) } })
    expect(await step()).toMatchObject({ status: 'COMPLETED', saved: 2, retryAt: null })
    expect(await db.questionBankItem.count({ where: { programId: id, status: 'PENDING_REVIEW' } })).toBe(2)
    expect(await readSetting(failureKey)).toBeUndefined()
    const now = Date.now()
    for (const code of ['AI_AUTO_DISCOVERY_FAILED', 'AI_AUTO_BOOTSTRAP_IN_PROGRESS']) {
      expect(router.questionBankProviderRetryAt(Object.assign(new Error(code), { code }), now)?.getTime()).toBe(now + 300_000)
    }
    expect(router.questionBankProviderRetryAt(new Error('TEXT_AI_ROUTER: الانتظار'), now)).toBeNull()
    expect(router.questionBankProviderRetryAt(Object.assign(new Error('hard'), { code: 'AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK' }), now)).toBeNull()
    // Permanent no-model configuration still fails. A plain old error
    // with no trusted wait code still follows the existing 3-failure guard.
    for (const kind of ['hard', 'legacy'] as const) {
      mode = kind
      await db.questionBankGenerationJob.update({ where: { id: jobId }, data: { status: 'QUEUED', saved: 1, finishedAt: null } })
      if (kind === 'legacy') await db.setting.upsert({ where: { key: failureKey }, create: { key: failureKey, value: priorFailure }, update: { value: priorFailure } })
      const result = await step()
      expect(result).toMatchObject({ status: 'FAILED', saved: 1, retryAt: null })
    }
  } finally {
    globalThis.fetch = originalFetch
    await db.setting.deleteMany({ where: { key: { in: [cursorKey, failureKey, traceKey] } } })
    await db.questionBankGenerationJob.deleteMany({ where: { id: jobId } })
    await db.program.deleteMany({ where: { id } })
    await db.$disconnect()
  }
}, 30_000)
