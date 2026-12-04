import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { thesisDigestSchema } from '../src/lib/thesis-digest'
import { scientificGroupResponseJsonSchema, scientificGroupOutputSchema, parseScientificOutput, verifyScientificGroup, assembleScientificReport } from '../src/lib/thesis-scientific-report'
import { scoreDefenseBreakdown } from '../src/lib/thesis-defense-score'
import { deriveThesisJourney, thesisResultLabel } from '../src/lib/thesis-journey'

function src(path: string) {
  return readFileSync(path, 'utf8')
}

function testWeightedDefenseScoreRedistributesMissingCriterion() {
  const result = scoreDefenseBreakdown([
    { criterion: 'methodology', score0to10: 8 },
    { criterion: 'results', score0to10: 6 },
  ])
  assert.equal(result.score, 70)
}

function testNullSecondDefenseQuestionKeepsThirdAsContribution() {
  const result = scoreDefenseBreakdown([
    { criterion: 'methodology', score0to10: 8 },
    { criterion: 'results', score0to10: null },
    { criterion: 'contribution', score0to10: 6 },
  ])
  assert.deepEqual(result.breakdown.map((item) => item.criterion), ['methodology', 'contribution'])
  assert.equal(result.score, 71)
}

function testFakePdfDocxRejectedByMagicBytes() {
  const route = src('src/app/api/thesis/upload-chunk/route.ts')
  assert(route.includes("buffer.subarray(0, 4).toString() === '%PDF'"), 'PDF magic bytes must be checked')
  assert(route.includes("buffer.subarray(0, 2).toString() === 'PK'"), 'DOCX zip magic bytes must be checked')
  assert(route.includes('يسمح فقط بملفات PDF أو DOCX صحيحة'), 'fake PDF/DOCX must be rejected')
}

function testRelevantArabicChunksUsesArabicNormalization() {
  const helper = src('src/lib/thesis-context.ts')
  assert(helper.includes("replace(/[إأآ]/g, 'ا')"), 'Arabic alef variants must be normalized')
  assert(helper.includes("replace(/ة/g, 'ه')"), 'Arabic taa marbuta must be normalized')
  assert(helper.includes('findRelevantThesisChunks'), 'relevant thesis chunk helper must exist')
}

function testDigestZodSchema() {
  const parsed = thesisDigestSchema.parse({
    problem: 'مشكلة البحث',
    objectives: ['هدف'],
    methodology: 'وصفي',
    sample: 'عينة',
    tools: ['استبانة'],
    keyFindings: ['نتيجة'],
    contributions: ['إسهام'],
    literatureCoverage: 'جيد',
    referencesCount: 12,
    weaknesses: ['ضعف'],
    sectionMap: [{ title: 'الفصل الأول', chunkFrom: 0, chunkTo: 2 }],
  })
  assert.equal(parsed.referencesCount, 12)
  assert.throws(() => thesisDigestSchema.parse({ referencesCount: -1 }), /too_small|Too small/)
}

function testHistoricalVerdictAndCompletedAttemptJourney() {
  assert.match(thesisResultLabel(null), /قرار الاجتياز غير محدد/)
  assert.match(thesisResultLabel(undefined), /قرار الاجتياز غير محدد/)
  assert.match(thesisResultLabel(false), /لم يجتز/)
  assert.match(thesisResultLabel(true), /ناجح/)
  const card = src('src/components/aact/StudentThesisTab.tsx')
  assert(card.includes('{thesisResultLabel(thesis.passed)}'), 'student card must use the same three-state verdict')
  const stage = (facts: Parameters<typeof deriveThesisJourney>[0], id: string) => deriveThesisJourney(facts).find(item => item.id === id)!
  const historical = { thesis: { status: 'RESULT_APPROVED', passed: null } }
  assert.match(stage(historical, 'result').detail, /قرار الاجتياز غير محدد/)
  assert.equal(stage(historical, 'graduation').state, 'BLOCKED')
  for (const kind of ['CONDITIONAL_PASS','REVISION_REQUIRED','REDEFENSE_REQUIRED']) {
    const facts = { thesis: { status: kind === 'REDEFENSE_REQUIRED' ? 'SUBMITTED' : 'FINAL_NEEDS_REVISION',
      defenseDate: null, defenseStatus: null, defenseCompletedAt: null, passed: null,
      defenseSessions: [{ state: 'COMPLETED', outcomeDecisions: [{ kind }] }] } }
    assert.equal(stage(facts, 'defense').state, 'DONE')
    assert.match(stage(facts, 'defense').detail, /اكتملت المحاولة السابقة/)
    assert.equal(stage(facts, 'result').state, 'ATTENTION')
    assert.equal(stage(facts, 'graduation').state, 'BLOCKED')
    assert.equal(stage(facts, 'schedule').state, kind === 'CONDITIONAL_PASS' ? 'DONE' : 'ATTENTION')
    assert.match(stage(facts, 'result').detail, kind === 'CONDITIONAL_PASS' ? /لا يلزم موعد جديد/ : /إعادة المناقشة|أعد المناقشة/)
  }
  const nextAttempt = { thesis: { status: 'SCHEDULED', defenseDate: '2026-12-10T12:00:00Z',
    defenseSessions: [{ state: 'SCHEDULED' }, { state: 'COMPLETED', outcomeDecisions: [{ kind: 'REDEFENSE_REQUIRED' }] }] } }
  assert.equal(stage(nextAttempt, 'defense').state, 'CURRENT')
  assert.equal(stage(nextAttempt, 'result').state, 'BLOCKED')
  const unknownCompletion = { thesis: { status: 'RESULT_APPROVED', defenseSessions: [{ state: 'LEGACY_RESULT_RECORDED' }] } }
  assert.equal(stage(unknownCompletion, 'defense').state, 'HISTORICAL')
}

function testScientificReportStructuredContract() {
  const schema = scientificGroupResponseJsonSchema
  assert.equal(schema.type, 'object')
  assert.deepEqual([...schema.required].sort(), Object.keys(scientificGroupOutputSchema.shape).sort())
  assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort())
  assert.equal(schema.properties.strengths.type, 'array')
  assert.equal(schema.properties.readiness.properties.level.type, 'string')
  const quote = 'The measured sample contained 6301 participants.'
  const source = { index: 4, text: quote, pageStart: 1, pageEnd: 1 }
  const finding = { assessment: 'Evidence-based observation', evidence: [{ chunkIndex: 4, quote }] }
  const raw = {
    executiveSummary: finding, methodologySuitability: finding, literatureEvaluation: finding,
    resultsAlignment: finding, titleConsistency: finding, citationQuality: finding,
    strengths: [finding], weaknesses: [], readiness: { ...finding, level: 'READY_FOR_HUMAN_REVIEW' },
  }
  const parsed = parseScientificOutput(JSON.stringify(raw))
  assert.throws(() => parseScientificOutput(JSON.stringify([raw])))
  const { readiness: _missing, ...incomplete } = raw
  assert.throws(() => parseScientificOutput(JSON.stringify(incomplete)))
  const verified = verifyScientificGroup(parsed, [source])
  assert.equal(verified.executiveSummary.evidence[0].quote, quote)
  assert.equal(verified.executiveSummary.evidence[0].pageStart, 1)
  const invented = verifyScientificGroup({ ...raw, readiness: {
    ...raw.readiness, evidence: [{ chunkIndex: 4, quote: 'This quotation was fabricated.' }],
  } }, [source])
  assert.equal(invented.readiness.unmatchedEvidenceCount, 1)
  assert.equal(invented.readiness.evidence.length, 0)
  assert.equal(invented.readiness.level, 'INSUFFICIENT_EVIDENCE')
  const report = assembleScientificReport({
    fileVersion: 2, title: 'Synthetic', groups: [invented],
    sourceCoverage: { unit: 'PDF_PAGES', total: 1, read: 1, missingPages: [], complete: true },
  })
  assert.equal(report.fileVersion, 2)
  assert.equal(report.recommendation, 'INSUFFICIENT_EVIDENCE')
}

for (const fn of [testWeightedDefenseScoreRedistributesMissingCriterion, testNullSecondDefenseQuestionKeepsThirdAsContribution, testFakePdfDocxRejectedByMagicBytes, testRelevantArabicChunksUsesArabicNormalization, testDigestZodSchema, testHistoricalVerdictAndCompletedAttemptJourney, testScientificReportStructuredContract]) {
  fn()
  console.log(`✓ ${fn.name}`)
}
