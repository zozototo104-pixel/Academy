import { z } from 'zod'

export const QUESTION_BANK_COGNITIVE_SKILLS = ['REMEMBER', 'UNDERSTAND', 'APPLY', 'ANALYZE', 'EVALUATE', 'CREATE'] as const
const cognitiveSkillSchema = z.enum(QUESTION_BANK_COGNITIVE_SKILLS)
// D3.3: فصل الطول الشكلي عن الجوهري. حدود اليوم التاريخية صارت خط
// التحذير الشكلي (SOFT): تجاوزها لا يقتل السؤال، بل يوسم بعلم
// LENGTH_FORMAL ويصل للمراجع البشري. حدود المخطط هنا هي الصلبة
// (HARD = ضعف الشكلية): تجاوزها طولٌ يفسد صلاحية السؤال امتحانيًا
// ويُرفض بسبب محدد QUESTION_LENGTH_INVALID.
export const FORMAL_LENGTH_CAPS = {
  text: 1200,
  sourceEvidence: 1800,
  option: 260,
  correctAnswer: 260,
  modelAnswer: 1800,
  correctRationale: 1000,
  distractorRationale: 500,
  sourceBookTitle: 220,
  sourceLocator: 220,
} as const

const commonQuestionFields = {
  text: z.string().min(12).max(2400),
  sourceEvidence: z.string().min(8).max(3600),
  sourceBookTitle: z.string().max(440).optional(),
  sourceLocator: z.string().max(440).optional(),
  cognitiveSkill: cognitiveSkillSchema,
  difficulty: z.enum(['EASY', 'MEDIUM', 'ADVANCED']),
  sourceIndex: z.number().int().positive(),
  correctRationale: z.string().min(4).max(2000).optional(),
  distractorRationales: z.array(z.string().max(1000)).max(6).default([]),
  qualityFlags: z.array(z.string().max(120)).max(20).default([]),
}
const optionSchema = z.string().min(1).max(520)
const generatedQuestionSchema = z.discriminatedUnion('type', [
  z.object({ ...commonQuestionFields, type: z.literal('MCQ'), options: z.array(optionSchema).min(3).max(6), correctAnswer: z.string().min(1).max(520), modelAnswer: z.string().max(3600).optional() }),
  z.object({ ...commonQuestionFields, type: z.literal('TF'), options: z.array(optionSchema).length(2), correctAnswer: z.enum(['صح', 'خطأ', '0', '1']), modelAnswer: z.string().max(3600).optional() }),
  z.object({ ...commonQuestionFields, type: z.literal('SHORT'), options: z.array(optionSchema).default([]), correctAnswer: z.string().max(520).nullable().optional(), modelAnswer: z.string().min(2).max(3600), rubric: z.unknown().optional() }),
  z.object({ ...commonQuestionFields, type: z.literal('ESSAY'), options: z.array(optionSchema).default([]), correctAnswer: z.string().max(520).nullable().optional(), modelAnswer: z.string().min(40).max(3600), rubric: z.unknown().optional() }),
]).superRefine((q, ctx) => {
  if (q.type !== 'MCQ') return
  const normalizedOptions = q.options.map((option) => option.replace(/\s+/g, ' ').trim())
  if (new Set(normalizedOptions).size !== normalizedOptions.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'MCQ_DUPLICATE_OPTIONS' })
  const rawAnswer = String(q.correctAnswer || '').replace(/\s+/g, ' ').trim()
  const answerIsIndex = /^\d+$/.test(rawAnswer) && Number(rawAnswer) >= 0 && Number(rawAnswer) < normalizedOptions.length
  const answerIsOption = normalizedOptions.includes(rawAnswer)
  if (!answerIsIndex && !answerIsOption) ctx.addIssue({ code: 'custom', path: ['correctAnswer'], message: 'MCQ_ANSWER_NOT_IN_OPTIONS' })
})

function normalizeArabicText(value: unknown) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[-_\s]+/g, ' ')
}

function normalizeDifficulty(value: unknown): 'EASY' | 'MEDIUM' | 'ADVANCED' | unknown {
  const normalized = normalizeArabicText(value)
  if (['easy', 'simple', 'basic', 'low', 'سهل', 'سهله', 'بسيط', 'بسيطه', 'اساسي', 'اساسيه', 'منخفض'].includes(normalized)) return 'EASY'
  if (['medium', 'moderate', 'normal', 'intermediate', 'متوسط', 'متوسطه', 'عادي', 'عاديه', 'معتدل', 'معتدله'].includes(normalized)) return 'MEDIUM'
  if (['advanced', 'hard', 'difficult', 'high', 'complex', 'متقدم', 'متقدمه', 'صعب', 'صعبه', 'عالي', 'عاليه', 'مركب', 'مركبه'].includes(normalized)) return 'ADVANCED'
  if (/easy|basic|simple/.test(normalized)) return 'EASY'
  if (/medium|moderate|intermediate/.test(normalized)) return 'MEDIUM'
  if (/advanced|hard|difficult|complex/.test(normalized)) return 'ADVANCED'
  return value
}

function normalizeCognitiveSkill(value: unknown): z.infer<typeof cognitiveSkillSchema> | unknown {
  const normalized = normalizeArabicText(value)
  const containsAny = (items: string[]) => items.some((item) => normalized.includes(item))
  if (containsAny(['remember', 'recall', 'knowledge', 'ذكر', 'تذكر', 'يتذكر', 'تذكير', 'استدعاء', 'معرفه'])) return 'REMEMBER'
  if (containsAny(['understand', 'comprehend', 'comprehension', 'فهم', 'يفهم', 'استيعاب', 'فهم واستيعاب'])) return 'UNDERSTAND'
  if (containsAny(['apply', 'application', 'تطبيق', 'يطبق'])) return 'APPLY'
  if (containsAny(['analyze', 'analyse', 'analysis', 'تحليل', 'يحلل'])) return 'ANALYZE'
  if (containsAny(['evaluate', 'evaluation', 'تقييم', 'يقيم', 'تقويم'])) return 'EVALUATE'
  if (containsAny(['create', 'creation', 'synthesis', 'إبداع', 'ابداع', 'ينشئ', 'انشاء', 'إنشاء', 'ابتكار', 'تركيب'])) return 'CREATE'
  return value
}

function normalizeTfAnswerText(value: unknown): 'صح' | 'خطأ' | null {
  const normalized = normalizeArabicText(value)
  if (['صح', 'صحيح', 'true', 'yes', 'y', 'ا'].includes(normalized)) return 'صح'
  if (['خطا', 'خطأ', 'غير صحيح', 'false', 'no', 'n', 'ب'].includes(normalized)) return 'خطأ'
  return null
}

function normalizeTfCorrectAnswer(value: unknown, options: unknown): unknown {
  const normalized = normalizeArabicText(value)
  if (/^\d+$/.test(normalized)) {
    const index = Number(normalized)
    const optionList = Array.isArray(options) ? options : []
    if (optionList.length > index) return normalizeTfAnswerText(optionList[index]) || optionList[index]
    if (index === 0) return 'صح'
    if (index === 1) return 'خطأ'
  }
  return normalizeTfAnswerText(value) || value
}

function normalizeCandidate(candidate: unknown): unknown {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate
  const q: Record<string, unknown> = { ...(candidate as Record<string, unknown>) }
  const qualityFlags = new Set<string>()
  const type = String(q.type || '').trim().toLowerCase()
  const aliases: Record<string, string> = { essay: 'ESSAY', 'مقالي': 'ESSAY', short_answer: 'SHORT', 'قصير': 'SHORT', true_false: 'TF', 'صح وخطأ': 'TF', 'صح/خطأ': 'TF', multiple_choice: 'MCQ', 'اختيار من متعدد': 'MCQ' }
  q.type = aliases[type] || type.toUpperCase()
  if (q.difficulty != null) q.difficulty = normalizeDifficulty(q.difficulty)
  if (q.cognitiveSkill != null) q.cognitiveSkill = normalizeCognitiveSkill(q.cognitiveSkill)
  for (const [key, value] of Object.entries(q)) {
    if (typeof value === 'string') q[key] = value.trim()
  }
  for (const key of ['options', 'distractorRationales']) {
    if (q[key] == null) q[key] = key === 'options' && q.type === 'TF' ? ['صح', 'خطأ'] : []
    else if (Array.isArray(q[key])) q[key] = q[key].map((v: unknown) => typeof v === 'string' ? v.trim() : v)
  }
  if (q.type === 'TF' && (!Array.isArray(q.options) || q.options.length < 2)) {
    q.options = ['صح', 'خطأ']
    qualityFlags.add('NORMALIZED_TF_OPTIONS')
  }
  if (typeof q.correctAnswer === 'number') q.correctAnswer = String(q.correctAnswer)
  if (q.type === 'TF' && q.correctAnswer != null) q.correctAnswer = normalizeTfCorrectAnswer(q.correctAnswer, q.options)
  if (q.type === 'MCQ' && typeof q.correctAnswer === 'string') {
    const answerText = q.correctAnswer.trim()
    const letterIndex: Record<string, number> = { 'أ': 0, 'ا': 0, 'ب': 1, 'ج': 2, 'د': 3, 'هـ': 4, 'ه': 4, A: 0, a: 0, B: 1, b: 1, C: 2, c: 2, D: 3, d: 3, E: 4, e: 4 }
    const idx = letterIndex[answerText]
    if ((answerText.length === 1 || answerText === 'هـ') && typeof idx === 'number' && Array.isArray(q.options) && idx < q.options.length) {
      q.correctAnswer = String(idx)
      qualityFlags.add('NORMALIZED_MCQ_LETTER')
    }
  }
  if (q.type === 'ESSAY' && typeof q.correctAnswer === 'string') {
    const answerText = q.correctAnswer.trim()
    const currentModelAnswer = typeof q.modelAnswer === 'string' ? q.modelAnswer.trim() : ''
    if (answerText.length > 260 && answerText.length >= 40 && answerText.length <= 1800 && (!currentModelAnswer || currentModelAnswer.length < answerText.length)) {
      q.modelAnswer = answerText
      q.correctAnswer = null
      qualityFlags.add('MOVED_ESSAY_LONG_ANSWER')
    }
  }
  if ((q.type === 'SHORT' || q.type === 'ESSAY') && typeof q.correctAnswer === 'string' && q.correctAnswer.trim() && !String(q.modelAnswer || '').trim()) {
    q.modelAnswer = q.correctAnswer
    q.correctAnswer = null
    qualityFlags.add('MOVED_ESSAY_ANSWER')
  }
  q.qualityFlags = Array.from(qualityFlags)
  return q
}

const looseGeneratedQuestionsSchema = z.object({ questions: z.array(z.unknown()).min(1).max(30) })

function parseJsonValue(raw: string): unknown {
  const text = String(raw || '').trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim()
  try {
    return JSON.parse(text)
  } catch (error) {
    console.warn('Failed to parse question bank AI JSON directly; trying fenced extraction.', error)
  }
  const objectStart = text.indexOf('{')
  const objectEnd = text.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) return JSON.parse(text.slice(objectStart, objectEnd + 1))
  const arrayStart = text.indexOf('[')
  const arrayEnd = text.lastIndexOf(']')
  if (arrayStart >= 0 && arrayEnd > arrayStart) return JSON.parse(text.slice(arrayStart, arrayEnd + 1))
  throw new Error('INVALID_JSON')
}

export function parseQuestionBatchEnvelope(raw: string): { questions: unknown[] } {
  const parsed = parseJsonValue(raw)
  if (Array.isArray(parsed)) return { questions: parsed }
  return looseGeneratedQuestionsSchema.parse(parsed)
}

function candidateText(candidate: unknown): string {
  if (candidate && typeof candidate === 'object' && 'text' in candidate) return String((candidate as { text?: unknown }).text || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  return String(candidate || '').replace(/\s+/g, ' ').trim().slice(0, 80)
}

function receivedValue(candidate: unknown, path: readonly PropertyKey[]) {
  let current: unknown = candidate
  for (const part of path) {
    if (typeof part === 'symbol') return undefined
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[String(part)]
  }
  if (Array.isArray(current)) return JSON.stringify(current)
  if (current == null) return ''
  return String(current).replace(/\s+/g, ' ').trim().slice(0, 180)
}

function readableIssueSummary(candidate: unknown, index: number, issues: readonly z.ZodIssue[]): string {
  const issue = issues[0]
  const field = (issue?.path || []).map(String).join('.') || 'question'
  const code = issue?.code || 'invalid'
  const reason = issue?.message || 'غير صالح'
  const type = candidate && typeof candidate === 'object' && 'type' in candidate ? String((candidate as { type?: unknown }).type || 'UNKNOWN') : 'UNKNOWN'
  return `index=${index} type=${type} field=${field} code=${code} received="${receivedValue(candidate, issue?.path ?? []) ?? ''}" reason="${reason}" question="${candidateText(candidate)}"`
}

function structuralReasonCode(issues: readonly z.ZodIssue[]): string {
  const issue = issues[0]
  // D3.3: تجاوز الحد الصلب لطول نصّي = رفض جوهري بسبب طول مفسد،
  // لا «خلل بنيوي» عام. (تجاوز عدد عناصر المصفوفات يبقى بنيويًا.)
  const origin = (issue as { origin?: string; type?: string } | undefined)?.origin ?? (issue as { type?: string } | undefined)?.type
  if (issue?.code === 'too_big' && origin === 'string') return 'QUESTION_LENGTH_INVALID'
  const field = (issue?.path || []).map(String).join('.')
  if (field === 'sourceEvidence') return 'SOURCE_EVIDENCE_REQUIRED'
  if (field === 'difficulty') return 'DIFFICULTY_REQUIRED'
  if (field === 'cognitiveSkill') return 'COGNITIVE_SKILL_REQUIRED'
  if (field === 'options' && issue?.message === 'MCQ_DUPLICATE_OPTIONS') return 'MCQ_DUPLICATE_OPTIONS'
  if (field === 'options') return 'MCQ_REQUIRES_AT_LEAST_3_OPTIONS'
  if (field === 'correctAnswer') return 'MCQ_ANSWER_NOT_IN_OPTIONS'
  return `STRUCTURAL_${(field || 'QUESTION').toUpperCase()}`
}

// D3.3: هل يتجاوز السؤال المقبول أي حد طول شكلي؟ (نصّي فقط)
export function formalLengthWarnings(q: {
  text?: string
  sourceEvidence?: string
  options?: string[]
  correctAnswer?: unknown
  modelAnswer?: string | null
  correctRationale?: string | null
  distractorRationales?: string[]
  sourceBookTitle?: string | null
  sourceLocator?: string | null
}): string[] {
  const caps = FORMAL_LENGTH_CAPS
  const over = (value: unknown, cap: number) => typeof value === 'string' && value.length > cap
  const anyOver =
    over(q.text, caps.text) ||
    over(q.sourceEvidence, caps.sourceEvidence) ||
    (q.options || []).some((option) => over(option, caps.option)) ||
    over(q.correctAnswer, caps.correctAnswer) ||
    over(q.modelAnswer, caps.modelAnswer) ||
    over(q.correctRationale, caps.correctRationale) ||
    (q.distractorRationales || []).some((item) => over(item, caps.distractorRationale)) ||
    over(q.sourceBookTitle, caps.sourceBookTitle) ||
    over(q.sourceLocator, caps.sourceLocator)
  return anyOver ? ['LENGTH_FORMAL'] : []
}

export function parseGeneratedQuestionCandidates(raw: string): { accepted: any[]; rejected: number; rejectedReasons: string[] } {
  const parsed = parseQuestionBatchEnvelope(raw)
  const accepted: any[] = []
  const rejectedReasons: string[] = []
  for (let index = 0; index < parsed.questions.length; index++) {
    const candidate = parsed.questions[index]
    const result = generatedQuestionSchema.safeParse(normalizeCandidate(candidate))
    if (result.success) {
      const warnings = formalLengthWarnings(result.data as never)
      if (warnings.length) {
        const data = result.data as { qualityFlags?: string[] }
        data.qualityFlags = [...new Set([...(data.qualityFlags || []), ...warnings])]
      }
      accepted.push(result.data)
    }
    else {
      rejectedReasons.push(structuralReasonCode(result.error.issues))
      console.warn(`question bank generated question rejected structurally: ${readableIssueSummary(candidate, index, result.error.issues)}`)
    }
  }
  return { accepted, rejected: rejectedReasons.length, rejectedReasons }
}
