import { composeCampusReply, typedFactsFromAuthorizedReply } from './campus-agent'
import type { answerCampusQuestion } from './campus-talk'

type RecordReply = NonNullable<ReturnType<typeof answerCampusQuestion>>

// The authorized record resolver sees the full question. Only public academic
// vocabulary may reach the writer, never the prompt, identifiers or record.
// Preserve the order of requested topics and negations in compound questions.
const vocabulary = new Set((
  'شو ايش ما ماذا متى متي وين اين هل كم لماذا كيف لا مش مو بدي اريد فقط بس عن من لي علي عندي ' +
  'بقي بقيت باقي ضايل متبقي متبقية محاولات محاولة محاولاتي امتحان امتحانات امتحاناتي اختبار اختباراتي ' +
  'فصل الفصل شامل وحدة وحدات وحداتي قراءة اقرا دراسة دراستي تقدم تقدمي انجاز انجازي وصلت ' +
  'واجب واجبات واجباتي تسليم محاضرة محاضرات محاضراتي رسالة رسالتي شهادة شهادتي موعد مواعيدي اليوم القادم'
).split(' '))

function publicQuestion(question: string) {
  const words = question.normalize('NFKC').replace(/[أإآ]/g, 'ا').replace(/[ً-ْـ]/g, '').split(/[^ء-ي]+/)
  return words.map(word => vocabulary.has(word) ? word : word.replace(/^و?(?:ال)?/, ''))
    .filter(word => vocabulary.has(word)).join(' ') || 'متابعة الدراسة'
}

export async function composeStudyRecord(question: string, record: RecordReply) {
  const fact = record.answer.trim()
  if (!fact) return null
  // Same semantic planner + typed-fact composer as the campus. Each
  // authorized record line is its own protected fact; never paste the
  // whole record back through one slot.
  const result = await composeCampusReply(
    { desk: 'academic-supervisor', question: publicQuestion(question) },
    record,
    undefined,
    { toolExecutor: async plan => typedFactsFromAuthorizedReply(record, plan) },
  )
  if (result.source !== 'ai' || /\{\{F/.test(result.answer)) return null
  return result.answer
}
