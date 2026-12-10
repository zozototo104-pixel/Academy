import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const evidence = 'هذا دليل حرفي طويل من الكتاب يثبت الإجابة ويطابق نص المصدر الأكاديمي كاملاً'
const reviewedAt = '2026-01-01T00:00:00.000Z'
const baseline = {
  id: 'bank-revision-1', programId: 'program-1', bookId: 'book-1', knowledgeItemId: 'ki-1', type: 'TF',
  text: 'هل وردت هذه القاعدة في نص المصدر؟', options: '["صح","خطأ"]', correctAnswer: '0', modelAnswer: null,
  sourceEvidence: evidence, sourceBookTitle: 'كتاب الاختبار', sourceLocator: 'مقطع 1',
  correctRationale: 'النص يثبت الإجابة', distractorRationales: null, cognitiveSkill: 'UNDERSTAND', difficulty: 'EASY',
  qualityFlags: '["SOURCE_GROUNDED","NEEDS_HUMAN_REVIEW"]',
  reviewNotes: JSON.stringify({ aiProvenance: { provider: 'GEMINI', model: 'test-generator' }, verifier: {
    provider: 'GROQ', model: 'test-reviewer', verifiedAt: reviewedAt, reason: 'تطابق النص', pending: false,
  } }),
  status: 'PENDING_REVIEW', generatedBy: 'AI', updatedAt: new Date(reviewedAt),
}
let row: Record<string, unknown>
let beforeUpdate: (() => void) | undefined
let writes = 0
mock.module('@/lib/db', () => ({
  db: {
    questionBankItem: {
      findUnique: async () => ({ ...row }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        beforeUpdate?.()
        if (Object.entries(where).some(([key, v]) => row[key] !== v)) {
          throw Object.assign(new Error('The selected revision changed'), { code: 'P2025' })
        }
        writes++
        row = { ...row, ...data }
        return row
      },
    },
  },
}))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'admin-qa', name: 'QA' }) }))
mock.module('@/lib/notify', () => ({ audit: async () => {}, notifyAdmins: async () => {} }))
mock.module('@/lib/supervisor-scope', () => ({
  requireSupervisor: async () => ({ id: 'supervisor-qa', name: 'QA' }),
  canAccessProgram: async () => true,
}))
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: async () => {} }))
mock.module('@/lib/ai-generation-progress', () => ({ getAiGenerationProgress: async () => ({}) }))
mock.module('@/lib/question-bank-job', () => ({
  ensureQuestionBankGenerationJob: async () => {}, readQuestionBankJobTrace: async () => {},
  runQuestionBankGenerationJobStep: async () => {}, runQuestionBankGenerationJobStepsUntil: async () => {},
}))
mock.module('@/lib/timing', () => ({
  withTiming: async (_name: string, run: () => unknown) => run(),
  withTimedResponse: async (run: () => unknown) => run(),
}))
mock.module('@/lib/text-ai', () => ({ textAiCompleteJson: async () => { throw Error('No external AI calls in this test') } }))
mock.module('@/lib/book-knowledge-source-scope', () => ({
  assertCurrentBookKnowledgeSources: async () => {}, currentBookChunkSource: {}, currentBookKnowledgeForStudy: {},
}))
mock.module('@/lib/program-exam-current-book-scope', () => ({
  lockProgramExamAssembly: async () => {}, programExamBankId: () => null, staleDraftQuestionSourceCount: async () => 0,
}))

const { bankReviewContentFingerprint, bankVerifierCoverage } = await import('@/lib/question-bank-review-provenance')
const { PATCH } = await import('@/app/api/admin/question-bank/route')
const { PATCH: editSupervisorQuestion } = await import('@/app/api/supervisor/questions/route')
const { buildQuestionBankRecord } = await import('@/lib/question-bank-evidence')
const { __testQualifiedQuestionBankItemForProgramExamForTests: qualifies } = await import('@/lib/program-exam-assembly')

function patch(body: Record<string, unknown>) {
  return PATCH(new NextRequest('http://fixture.invalid/api/admin/question-bank', {
    method: 'PATCH', body: JSON.stringify({ id: baseline.id, ...body }),
  }))
}
function notes() { return JSON.parse(String(row.reviewNotes)) }
function isQualified() { return qualifies(row as Parameters<typeof qualifies>[0]) }

beforeEach(() => { row = { ...baseline }; beforeUpdate = undefined; writes = 0 })

test('human approval of unchanged content leaves the actual independent verdict eligible', async () => {
  expect((await patch({ status: 'APPROVED', text: baseline.text, options: ['صح', 'خطأ'] })).status).toBe(200)
  expect(notes().verifier.verifiedAt).toBe(reviewedAt)
  expect(isQualified()).toBe(true)
})

test('editing the answer and stem keeps history but cannot reuse the old verdict even if human-approved', async () => {
  const next = await patch({ status: 'APPROVED', text: 'هل يناقض السؤال دليل المصدر نفسه؟', correctAnswer: '1' })
  expect(next.status).toBe(200)
  expect(row.status).toBe('APPROVED')
  expect(row.correctAnswer).toBe('1')
  expect(notes().verifier.verifiedAt).toBe(reviewedAt)
  expect(notes().verifier.pending).toBe(true)
  expect(notes().aiProvenance.provider).toBe('GEMINI')
  expect(JSON.parse(String(row.qualityFlags))).not.toContain('SOURCE_GROUNDED')
  expect(isQualified()).toBe(false)
  expect((await patch({ status: 'APPROVED' })).status).toBe(200)
  expect(isQualified()).toBe(false)
})

test.each([{ difficulty: 'ADVANCED' }, { cognitiveSkill: 'APPLY' }])('editing classification %j invalidates an old approval', async change => {
  expect((await patch({ status: 'APPROVED', ...change })).status).toBe(200)
  expect(notes().verifier.pending).toBe(true)
  expect(isQualified()).toBe(false)
})

test('a supervisor changing a bank question cannot carry its previous independent verdict forward', async () => {
  row.program = { titleAr: 'QA' }
  const response = await editSupervisorQuestion(new NextRequest('http://fixture.invalid/api/supervisor/questions', {
    method: 'PATCH', body: JSON.stringify({ kind: 'BANK', questionId: baseline.id, type: 'TF',
      text: baseline.text, options: ['صح', 'خطأ'], correctAnswer: '0', difficulty: 'ADVANCED' }),
  }))
  expect(response.status).toBe(200)
  expect(notes().verifier.pending).toBe(true)
  expect(JSON.parse(String(row.qualityFlags))).not.toContain('SOURCE_GROUNDED')
})

test('legacy stamps cover content only and never attest the current classification', () => {
  const original = JSON.parse(baseline.reviewNotes).verifier
  const withV1 = { ...baseline, reviewNotes: JSON.stringify({ verifier: {
    ...original, contentFingerprint: bankReviewContentFingerprint(baseline, 'v1'),
  } }) }
  expect(bankVerifierCoverage(baseline)).toBe('content-only')
  expect(bankVerifierCoverage(withV1)).toBe('content-only')
  expect(bankVerifierCoverage({ ...withV1, text: 'A different question' })).toBeNull()
})

test('a human note is stored separately and cannot replace the verifier or reset a stale verdict', async () => {
  const clone = JSON.stringify({ verifier: { provider: 'untrusted-input', model: 'not-a-verifier-result', verifiedAt: reviewedAt, pending: false } })
  expect((await patch({ reviewNotes: clone })).status).toBe(200)
  expect(notes().verifier.provider).toBe('GROQ')
  expect(notes().humanReviewNote).toBe(clone)
  expect((await patch({ text: 'هل يصح تغيير هذه العبارة بعد مراجعتها؟' })).status).toBe(200)
  expect((await patch({ status: 'APPROVED', reviewNotes: baseline.reviewNotes })).status).toBe(200)
  expect(notes().verifier.pending).toBe(true)
  expect(isQualified()).toBe(false)
})

test('an approval cannot restore old proof when a second editor supersedes the question during save', async () => {
  beforeUpdate = () => { row = { ...row, text: 'تعديل متزامن قبل اكتمال الاعتماد', updatedAt: new Date('2026-01-01T00:01:00Z'),
    qualityFlags: '[]', reviewNotes: JSON.stringify({ verifier: { pending: true } }) } }
  expect((await patch({ status: 'APPROVED' })).status).toBe(409)
  expect(writes).toBe(0)
  expect(row.status).toBe('PENDING_REVIEW')
  expect(notes().verifier.pending).toBe(true)
  expect(row.text).toBe('تعديل متزامن قبل اكتمال الاعتماد')
})

test('newly saved provenance is bound to the actual stored text, options, answer and source', () => {
  const { verifier: verdict } = JSON.parse(baseline.reviewNotes)
  const saved = buildQuestionBankRecord({
    type: baseline.type, text: baseline.text, options: baseline.options, correctAnswer: baseline.correctAnswer,
    sourceEvidence: evidence, sourceBookTitle: baseline.sourceBookTitle, sourceLocator: baseline.sourceLocator,
    correctRationale: baseline.correctRationale, cognitiveSkill: baseline.cognitiveSkill, difficulty: baseline.difficulty,
    qualityFlags: ['SOURCE_GROUNDED'], verifierProvider: verdict.provider, verifierModel: verdict.model,
    verifiedAt: verdict.verifiedAt, verifierReason: verdict.reason,
  }, { programId: baseline.programId, knowledgeItemId: baseline.knowledgeItemId, bookId: baseline.bookId, classificationReviewed: true, provider: 'GEMINI', model: 'test-generator' })
  const approved = { ...saved, status: 'APPROVED' }
  expect(qualifies(approved)).toBe(true)
  expect(bankVerifierCoverage(approved)).toBe('content-and-classification')
  expect(qualifies({ ...approved, difficulty: 'ADVANCED' })).toBe(false)
  expect(qualifies({ ...approved, cognitiveSkill: 'APPLY' })).toBe(false)
  expect(qualifies({ ...approved, correctAnswer: '1' })).toBe(false)
  expect(qualifies({ ...approved, knowledgeItemId: 'different-extract' })).toBe(false)
  expect(qualifies({ ...approved, qualityFlags: '[]' })).toBe(false)
})
