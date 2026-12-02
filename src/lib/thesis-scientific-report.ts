import { z } from 'zod'
import { stripPostgresForbiddenChars } from '@/lib/postgres-text'

const rawEvidence = z.object({ chunkIndex: z.number().int().nonnegative(), quote: z.string().trim().min(8).max(350) })
const rawFinding = z.object({ assessment: z.string().trim().min(1).max(1600), evidence: z.array(rawEvidence).max(4) })
const recommendationLevel = z.enum(['READY_FOR_HUMAN_REVIEW', 'NEEDS_REVISION', 'INSUFFICIENT_EVIDENCE'])
const rawQuestion = z.object({
  question: z.string().trim().min(10).max(600),
  focus: z.string().trim().min(2).max(120),
  expectedDiscussion: z.string().trim().min(5).max(1000),
  evidence: z.array(rawEvidence).min(1).max(3),
})
export const scientificGroupOutputSchema = z.object({
  executiveSummary: rawFinding,
  methodologySuitability: rawFinding,
  literatureEvaluation: rawFinding,
  resultsAlignment: rawFinding,
  titleConsistency: rawFinding,
  citationQuality: rawFinding,
  strengths: z.array(rawFinding).max(8),
  weaknesses: z.array(rawFinding).max(8),
  readiness: rawFinding.extend({ level: recommendationLevel }),
})
// Gemini's supported JSON Schema subset describes the response structure.
// Zod remains authoritative for trimmed strings, length limits and evidence;
// a provider's structured-output mode is not a substitute for validation.
const scientificEvidenceJson = {
  type: 'object', additionalProperties: false, required: ['chunkIndex', 'quote'],
  properties: {
    chunkIndex: { type: 'integer', minimum: 0, description: 'Exact source chunk index' },
    quote: { type: 'string', description: 'Verbatim source quotation, 8–350 characters' },
  },
}
const scientificFindingJson = {
  type: 'object', additionalProperties: false, required: ['assessment', 'evidence'],
  properties: {
    assessment: { type: 'string', description: 'Concise assessment, 1–1600 characters' },
    evidence: { type: 'array', maxItems: 4, items: scientificEvidenceJson },
  },
}
export const scientificGroupResponseJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(scientificGroupOutputSchema.shape),
  properties: {
    executiveSummary: scientificFindingJson,
    methodologySuitability: scientificFindingJson,
    literatureEvaluation: scientificFindingJson,
    resultsAlignment: scientificFindingJson,
    titleConsistency: scientificFindingJson,
    citationQuality: scientificFindingJson,
    strengths: { type: 'array', maxItems: 3, items: scientificFindingJson },
    weaknesses: { type: 'array', maxItems: 3, items: scientificFindingJson },
    readiness: {
      ...scientificFindingJson,
      required: [...scientificFindingJson.required, 'level'],
      properties: {
        ...scientificFindingJson.properties,
        level: { type: 'string', enum: recommendationLevel.options },
      },
    },
  },
}

export const preparationQuestionOutputSchema = z.object({ questions: z.array(rawQuestion).max(5) })
const verifiedEvidence = rawEvidence.extend({
  pageStart: z.number().int().positive().nullable(),
  pageEnd: z.number().int().positive().nullable(),
})
const verifiedFinding = z.object({
  assessment: z.string().min(1),
  evidence: z.array(verifiedEvidence),
  unmatchedEvidenceCount: z.number().int().nonnegative(),
})
export const verifiedScientificGroupSchema = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  executiveSummary: verifiedFinding,
  methodologySuitability: verifiedFinding,
  literatureEvaluation: verifiedFinding,
  resultsAlignment: verifiedFinding,
  titleConsistency: verifiedFinding,
  citationQuality: verifiedFinding,
  strengths: z.array(verifiedFinding),
  weaknesses: z.array(verifiedFinding),
  readiness: verifiedFinding.extend({ level: recommendationLevel }),
})
export type ScientificGroup = z.infer<typeof verifiedScientificGroupSchema>
export type ScientificEvidence = z.infer<typeof verifiedEvidence>
export const thesisScientificReportSchema = z.object({
  schemaVersion: z.literal(1),
  fileVersion: z.number().int().nonnegative(),
  title: z.string(),
  sourceCoverage: z.object({
    unit: z.enum(['PDF_PAGES', 'TEXT_SEGMENTS']),
    total: z.number().int().positive(),
    read: z.number().int().nonnegative(),
    missingPages: z.array(z.number().int().positive()),
    complete: z.boolean(),
  }),
  recommendation: recommendationLevel,
  groups: z.array(verifiedScientificGroupSchema).min(1),
})
export type ThesisScientificReport = z.infer<typeof thesisScientificReportSchema>
type Source = { index: number; text: string; pageStart: number | null; pageEnd: number | null }
const normalize = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim()

// Four 4k-character chunks leave room for metadata and the report prompt.
// Keep all source characters and process one durable group per step.
export function planScientificSourceGroups(chunks: readonly { index: number }[]) {
  const groups: { from: number; to: number; indexes: number[] }[] = []
  for (let offset = 0; offset < chunks.length; offset += 4) {
    const indexes = chunks.slice(offset, offset + 4).map(chunk => chunk.index)
    groups.push({ from: indexes[0], to: indexes[indexes.length - 1], indexes })
  }
  return groups
}
export function scientificSourceInput(sources: readonly Source[]) {
  if (sources.some(source => !source.text.trim() || source.text.length > 4000)) throw new Error('THESIS_SCIENTIFIC_SOURCE_INVALID')
  const input = sources.map(source => '# ' + source.index + '\n' + source.text).join('\n\n')
  if (input.length > 24000) throw new Error('THESIS_SCIENTIFIC_SOURCE_LIMIT')
  return input
}
function parseJson(text: string): unknown {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return JSON.parse(match ? match[1] : text)
}
export function parseScientificOutput(text: string) {
  return scientificGroupOutputSchema.parse(parseJson(text))
}
export function parsePreparationQuestions(text: string) {
  return preparationQuestionOutputSchema.parse(parseJson(text))
}
// Only attest that the excerpt occurs in extracted text. No model-provided
// page numbers are trusted. An excerpt is not proof of the interpretation.
function evidenceVerifier(sources: readonly Source[]) {
  if (!sources.length || new Set(sources.map(s => s.index)).size !== sources.length) throw new Error('THESIS_SCIENTIFIC_SOURCE_MISSING')
  const map = new Map(sources.map(source => [source.index, source]))
  return function check(refs: z.infer<typeof rawEvidence>[]) {
    const evidence: ScientificEvidence[] = []
    const seen = new Set<string>()
    let unmatchedEvidenceCount = 0
    for (const ref of refs) {
      const source = map.get(ref.chunkIndex)
      const quote = normalize(stripPostgresForbiddenChars(ref.quote))
      if (!source || quote.length < 8 || !normalize(source.text).includes(quote)) {
        unmatchedEvidenceCount++
        continue
      }
      const key = ref.chunkIndex + ':' + quote
      if (seen.has(key)) continue
      seen.add(key)
      evidence.push({ chunkIndex: source.index, quote,
        pageStart: source.pageStart && source.pageStart > 0 ? source.pageStart : null,
        pageEnd: source.pageEnd && source.pageEnd > 0 ? source.pageEnd : null })
    }
    return { evidence, unmatchedEvidenceCount }
  }
}
export function verifyScientificGroup(raw: unknown, sources: readonly Source[]) {
  const result = scientificGroupOutputSchema.parse(raw)
  const check = evidenceVerifier(sources)
  function finding(item: z.infer<typeof rawFinding>) {
    const assessment = stripPostgresForbiddenChars(item.assessment).trim()
    if (!assessment) throw new Error('THESIS_SCIENTIFIC_ASSESSMENT_EMPTY')
    return { assessment, ...check(item.evidence) }
  }
  const readiness = finding(result.readiness)
  const group = verifiedScientificGroupSchema.parse({
    from: sources[0].index, to: sources[sources.length - 1].index,
    executiveSummary: finding(result.executiveSummary),
    methodologySuitability: finding(result.methodologySuitability),
    literatureEvaluation: finding(result.literatureEvaluation),
    resultsAlignment: finding(result.resultsAlignment),
    titleConsistency: finding(result.titleConsistency),
    citationQuality: finding(result.citationQuality),
    strengths: result.strengths.map(finding),
    weaknesses: result.weaknesses.map(finding),
    readiness: { ...readiness,
      level: readiness.evidence.length && !readiness.unmatchedEvidenceCount ? result.readiness.level : 'INSUFFICIENT_EVIDENCE' },
  })
  return group
}
export function verifyPreparationQuestions(raw: unknown, sources: readonly Source[]) {
  const result = preparationQuestionOutputSchema.parse(raw)
  const check = evidenceVerifier(sources)
  const questions = result.questions.flatMap(item => {
    const refs = check(item.evidence)
    const question = stripPostgresForbiddenChars(item.question).trim()
    const focus = stripPostgresForbiddenChars(item.focus).trim()
    const expectedDiscussion = stripPostgresForbiddenChars(item.expectedDiscussion).trim()
    return refs.evidence.length && !refs.unmatchedEvidenceCount && question.length >= 10 && focus && expectedDiscussion
      ? [{ question, focus, expectedDiscussion, evidence: refs.evidence }] : []
  })
  return { questions, discarded: result.questions.length - questions.length }
}
export function assembleScientificReport(input: {
  fileVersion: number; title: string; sourceCoverage: ThesisScientificReport['sourceCoverage']; groups: ScientificGroup[]
}): ThesisScientificReport {
  const recommendation = !input.sourceCoverage.complete ||
    input.groups.some(group => group.readiness.level === 'INSUFFICIENT_EVIDENCE') ? 'INSUFFICIENT_EVIDENCE'
    : input.groups.some(group => group.readiness.level === 'NEEDS_REVISION') ? 'NEEDS_REVISION' : 'READY_FOR_HUMAN_REVIEW'
  return thesisScientificReportSchema.parse({ schemaVersion: 1, ...input, recommendation })
}
