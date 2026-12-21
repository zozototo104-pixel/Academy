import { autoRankingForPurpose } from './text-ai'
import { composeCampusReply } from './campus-agent'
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
  // The regular student portal must not opt into a preview-only key path.
  // Leave model selection, exclusion and budget enforcement to the platform.
  const ranking = await autoRankingForPurpose('CHAT').catch(() => [])
  if (!ranking.some(candidate => !candidate.excludedReason && candidate.costTier === 'free')) return null
  // Keep the entire verified result together. Swapping two independent
  // placeholders could associate the wrong attempt count with an exam.
  const slot = '«بيان أكاديمي محمي»'
  const result = await composeCampusReply(
    {
      desk: 'academic-supervisor',
      question: publicQuestion(question) +
        '؟ صغ جوابًا مباشرًا لسؤالي وضع تفاصيل السجل المحمية في مكانها مرة واحدة. لا تستنتج حالة أو نتيجة من الرمز.',
    },
    { desk: record.desk, intent: record.intent, answer: slot },
  )
  if (result.source !== 'ai') return null
  const parts = result.answer.split(slot)
  if (parts.length !== 2 || !/\p{L}/u.test(parts.join('')) || /\{\{F/.test(result.answer)) return null
  return parts.join(fact)
}
