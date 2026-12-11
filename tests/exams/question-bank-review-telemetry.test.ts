import { expect, mock, test } from 'bun:test'
import { describeQuestionBankReview } from '../../src/lib/question-bank-review'

mock.module('@/lib/db', () => ({ db: { aiPipelineOperationLog: { create: async () => ({}) } } }))
mock.module('@/lib/text-ai', () => ({ pipelineConfigSnapshot: async () => ({ policy: 'balanced', allowedModels: [], verifierPreferred: [] }) }))
const { __setPipelineLogDepsForTests, withPipelineRun } = await import('../../src/lib/ai-pipeline-log')
const context = { generatorProvider: 'GEMINI', generatorModel: 'fixture', inputCount: 4 }

test('a returned pending verifier batch is not a successful review or a grounded output', async () => {
  const rows: Array<Record<string, unknown>> = []
  __setPipelineLogDepsForTests({
    writer: async row => { rows.push({ ...row }) },
    snapshot: async () => ({ policy: 'balanced', allowedModels: [], verifierPreferred: [] }),
  })
  const pending = Array.from({ length: 4 }, () => ({ verificationPending: true, qualityFlags: ['SOURCE_LINKED'] }))
  const out = await withPipelineRun({ stage: 'REVIEW' }, async () => pending, rows => describeQuestionBankReview(rows, context))
  expect(out).toBe(pending)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    success: false, failureCategory: 'VERIFIER_PENDING', outputCount: 0, provider: null,
    detail: { returnedCount: 4, groundedCount: 0, pendingCount: 4, notGroundedCount: 0, reviewState: 'REVIEW_PENDING' },
  })
})

test('a verified, pending and rejected result in one batch keeps separate truthful counts', () => {
  const outcome = describeQuestionBankReview([
    { verifierProvider: 'OPENAI', verifierModel: 'fixture-reviewer', qualityFlags: ['SOURCE_GROUNDED'] },
    { verificationPending: true, qualityFlags: ['SOURCE_GROUNDED'] },
    { qualityFlags: ['NEEDS_HUMAN_REVIEW'] },
  ], { ...context, inputCount: 3 })
  expect(outcome).toMatchObject({
    provider: 'OPENAI', model: 'fixture-reviewer', outputCount: 1,
    detail: { returnedCount: 3, groundedCount: 1, pendingCount: 1, notGroundedCount: 1, reviewState: 'PARTIALLY_VERIFIED' },
  })
  expect(outcome.success).toBeUndefined()
})
