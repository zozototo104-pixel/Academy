import { currentBookKnowledgeForStudy } from '@/lib/book-knowledge-source-scope'
import { db } from '@/lib/db'
import { geminiCompleteJson, ensureGeminiKey } from '@/lib/gemini'
import { localAgentConfig, localChatComplete } from '@/lib/open-source-llm'
import { cleanAcademicGeneratedText, looksLikeBrokenAcademicOutput } from '@/lib/knowledge-bank'

type GeneratedQuestion = {
  type: 'MCQ' | 'TF' | 'SHORT' | 'ESSAY'
  text: string
  options?: string[]
  correctAnswer?: string
  modelAnswer?: string
  sourceEvidence?: string
  sourceBookTitle?: string
  cognitiveSkill?: string
  difficulty?: string
  correctRationale?: string
  points?: number
}

function safeJson(text: string): any {
  const raw = String(text || '').trim()
  try { return JSON.parse(raw) } catch (error) { console.warn('Failed to parse supervisor assessment AI JSON directly; trying extracted JSON.', error) }
  const match = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/)
  if (match) {
    try { return JSON.parse(match[0]) } catch (error) { console.warn('Failed to parse extracted supervisor assessment AI JSON.', error) }
  }
  return null
}

function normalizeType(t: any): GeneratedQuestion['type'] {
  const x = String(t || '').toUpperCase()
  if (x.includes('TF') || x.includes('TRUE')) return 'TF'
  if (x.includes('SHORT')) return 'SHORT'
  if (x.includes('ESSAY') || x.includes('ARTICLE')) return 'ESSAY'
  return 'MCQ'
}

function cleanQuestionPart(value: unknown, fallback = '', max = 1200, allowShort = false) {
  const cleaned = cleanAcademicGeneratedText(value, max)
  return cleaned && !looksLikeBrokenAcademicOutput(cleaned, { allowShort }) ? cleaned : fallback
}

function cleanQuestionOptions(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of values) {
    const cleaned = cleanQuestionPart(v, '', 260, true)
    const key = cleaned.toLowerCase().replace(/\s+/g, ' ')
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= 5) break
  }
  return out.length >= 2 ? out : undefined
}

export const AI_UNAVAILABLE_MESSAGE = 'المساعد غير متاح حالياً، حاول بعد قليل'

function aiUnavailableError(): Error {
  const error = new Error(AI_UNAVAILABLE_MESSAGE)
  ;(error as Error & { code?: string }).code = 'AI_UNAVAILABLE'
  return error
}

async function completionJson(system: string, prompt: string): Promise<any> {
  const local = await localAgentConfig().catch(() => null)
  if (local?.enabled) {
    try {
      const out = await localChatComplete({
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        temperature: 0.25,
        maxTokens: 4500,
      })
      const parsed = safeJson(out)
      if (parsed) return parsed
    } catch (e) {
      console.error('local assessment generation failed', e)
    }
  }
  const hasGemini = await ensureGeminiKey().catch(() => false)
  if (hasGemini) {
    const out = await geminiCompleteJson({
      system,
      history: [{ role: 'user', text: prompt }],
      temperature: 0.2,
      maxOutputTokens: 5000,
      // Step 7i: explicit purpose so the auto ranking for GENERATION
      // applies (governed shim). The local open-source attempt above
      // stays as configured (B7: separate local path).
      purpose: 'GENERATION',
      taskType: 'SUPERVISOR_ASSESSMENT',
    })
    const parsed = safeJson(out)
    if (parsed) return parsed
  }
  throw aiUnavailableError()
}

export async function generateSupervisorQuestions(opts: {
  programId: string
  bookIds?: string[]
  semester?: number
  count?: number
  assessmentType?: string
  studentName?: string
  levelLabel?: string
  specialty?: string
}) {
  const count = Math.max(3, Math.min(40, Number(opts.count || 10)))
  const whereBooks: any = { programId: opts.programId }
  if (opts.bookIds?.length) whereBooks.id = { in: opts.bookIds }
  if (opts.semester) whereBooks.OR = [{ semester: opts.semester }, { semester: null }]
  const [program, books, knowledge] = await Promise.all([
    db.program.findUnique({ where: { id: opts.programId }, select: { titleAr: true, category: true, description: true } }),
    db.book.findMany({ where: whereBooks, take: 8, select: { id: true, title: true, titleEn: true, description: true, readingDepth: true, assessmentOrientation: true, semester: true } }),
    db.bookKnowledgeItem.findMany({
      where: { programId: opts.programId, AND: [currentBookKnowledgeForStudy], ...(opts.bookIds?.length ? { bookId: { in: opts.bookIds } } : {}), ...(opts.semester ? { OR: [{ semester: opts.semester }, { semester: null }] } : {}) },
      orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }],
      take: 50,
      include: { book: { select: { title: true } } },
    }),
  ])
  const level = opts.levelLabel || (program?.category === 'DOCTORATE' ? 'دكتوراه مهنية' : program?.category === 'MASTERS' ? 'ماجستير مهني' : program?.category === 'DIPLOMA' ? 'دبلوم مهني' : 'برنامج مهني')
  void level
  const specialty = opts.specialty || program?.titleAr || 'تخصص الطالب'
  const cleanKnowledge = knowledge.map((k: any) => ({
    ...k,
    title: cleanAcademicGeneratedText(k.title, 220),
    summary: cleanAcademicGeneratedText(k.summary, 900),
    excerpt: k.excerpt ? cleanAcademicGeneratedText(k.excerpt, 500) : '',
  })).filter((k: any) => k.title && k.summary && !looksLikeBrokenAcademicOutput(k.title, { allowShort: true }) && !looksLikeBrokenAcademicOutput(k.summary) && (!k.excerpt || !looksLikeBrokenAcademicOutput(k.excerpt)))
  const context = [
    `البرنامج: ${program?.titleAr || specialty}`,
    `المستوى: ${level}`,
    `نوع التقييم: ${opts.assessmentType || 'اختبار خاص من المشرف'}`,
    `الفصل: ${opts.semester || 1}`,
    `الكتب: ${books.map((b) => b.title).join(' | ') || 'غير محدد'}`,
    `بنك المعرفة:` ,
    ...cleanKnowledge.slice(0, 35).map((k: any, i: number) => `${i + 1}. [${k.category}] ${k.title}: ${k.summary}${k.excerpt ? ` — مقتطف: ${k.excerpt.slice(0, 240)}` : ''}${k.book?.title ? ` — المصدر: ${k.book.title}` : ''}`),
  ].join('\n')
  const system = 'أنت خبير قياس وتقويم أكاديمي مهني. أعد JSON صالحاً فقط بدون Markdown. الأسئلة يجب أن تكون واضحة ومنطقية ومبنية حصراً على بنك المعرفة والكتب، وليست عبارات مشوهة أو مترجمة آلياً.'
  const prompt = `ولّد ${count} سؤالاً خاصاً بطالب واحد. راعِ أن أسئلة الدبلوم مباشرة وتطبيقية، الماجستير تحليلية، والدكتوراه نقدية ومتقدمة.\n\n${context}\n\nأعد الصيغة التالية فقط:\n{ "questions": [ { "type": "MCQ|TF|SHORT|ESSAY", "text": "...", "options": ["..."], "correctAnswer": "0", "modelAnswer": "...", "sourceEvidence": "دليل قصير من المعرفة", "sourceBookTitle": "اسم الكتاب", "cognitiveSkill": "UNDERSTAND|APPLY|ANALYZE|EVALUATE", "difficulty": "EASY|MEDIUM|ADVANCED", "correctRationale": "سبب الصحة", "points": 2 } ] }`
  try {
    const parsed = await completionJson(system, prompt)
    const arr = Array.isArray(parsed) ? parsed : parsed?.questions
    if (Array.isArray(arr) && arr.length) {
      return arr.slice(0, count).map((q: any, idx: number) => {
        const type = normalizeType(q.type)
        const text = cleanQuestionPart(q.text, `سؤال تطبيقي رقم ${idx + 1} في ${specialty}`, 900)
        const modelAnswer = cleanQuestionPart(q.modelAnswer || q.model_answer, `إجابة نموذجية تربط السؤال بمحتوى الكتاب وبسياق ${specialty}.`, 1200)
        const sourceEvidence = cleanQuestionPart(q.sourceEvidence || q.source_evidence, '', 700, true)
        const sourceBookTitle = cleanQuestionPart(q.sourceBookTitle || q.source_book_title, books[0]?.title || 'بنك المعرفة', 180, true)
        return {
          type,
          text,
          options: cleanQuestionOptions(q.options),
          correctAnswer: String(q.correctAnswer ?? q.correct_answer ?? '').trim(),
          modelAnswer,
          sourceEvidence,
          sourceBookTitle,
          cognitiveSkill: String(q.cognitiveSkill || q.skill || 'APPLY').trim(),
          difficulty: String(q.difficulty || 'MEDIUM').trim(),
          correctRationale: cleanQuestionPart(q.correctRationale || q.rationale, 'الإجابة الصحيحة تربط الفكرة بدليل من الكتاب والسياق المهني.', 700),
          points: Math.max(1, Math.min(10, Number(q.points || (type === 'ESSAY' ? 6 : type === 'SHORT' ? 4 : 2)))),
        }
      }).filter((q: GeneratedQuestion) => q.text.length > 8 && !looksLikeBrokenAcademicOutput(q.text) && !looksLikeBrokenAcademicOutput(q.modelAnswer || ''))
    }
  } catch (e) {
    console.error('supervisor assessment AI generation failed', e)
    throw aiUnavailableError()
  }
  throw aiUnavailableError()
}

export async function gradeSupervisorAttemptWithAi(opts: {
  assessmentTitle: string
  passScore: number
  questions: { id: string; type: string; text: string; correctAnswer?: string | null; modelAnswer?: string | null; points: number }[]
  answers: { questionId: string; answerText?: string | null; selectedOption?: number | null }[]
  // Attempt policy (owner decision 2026-10-30): correct answers are revealed
  // in feedback only when this attempt passes or it is the last allowed one.
  attemptNumber?: number
  maxAttempts?: number
}) {
  const attemptNumber = Math.max(1, opts.attemptNumber || 1)
  const maxAttempts = Math.max(attemptNumber, opts.maxAttempts || 3)
  const isLastAttempt = attemptNumber >= maxAttempts
  const total = opts.questions.reduce((s, q) => s + (q.points || 0), 0) || 1
  let earned = 0
  const perQuestion: Record<string, { points: number; isCorrect?: boolean; feedback: string }> = {}
  const mcqCorrectText = new Map<string, string>()
  for (const q of opts.questions) {
    const ans = opts.answers.find((a) => a.questionId === q.id)
    if (q.type === 'MCQ' || q.type === 'TF') {
      const correct = String(q.correctAnswer ?? '').trim()
      const selected = ans?.selectedOption != null ? String(ans.selectedOption) : String(ans?.answerText || '').trim()
      const ok = correct !== '' && selected === correct
      const pts = ok ? q.points : 0
      earned += pts
      mcqCorrectText.set(q.id, correct)
      // Feedback text is filled after the final score is known (below):
      // whether the correct answer may be shown depends on passing.
      perQuestion[q.id] = { points: pts, isCorrect: ok, feedback: '' }
    }
  }

  const openQuestions = opts.questions.filter((q) => q.type === 'SHORT' || q.type === 'ESSAY')
  if (openQuestions.length) {
    const system = 'أنت مصحح أكاديمي عادل. أعد JSON فقط. صحح بإيجاز وفق الإجابة النموذجية ولا تجامل الطالب.'
    const revealRule = isLastAttempt
      ? ''
      : '\nقاعدة صارمة: هذه ليست المحاولة الأخيرة للطالب — لا تذكر الإجابة النموذجية ولا أي جزء من محتواها في الملاحظات، ولا تلمّح إلى الجواب الصحيح؛ اكتفِ بوصف مواضع القصور في إجابة الطالب وما يحتاج إلى مراجعته.'
    const prompt = `صحح الأسئلة المفتوحة في اختبار: ${opts.assessmentTitle}${revealRule}\nأعد: {"grades":[{"questionId":"...","points":0,"feedback":"..."}],"overall":"..."}\n\nالأسئلة والإجابات:\n${openQuestions.map((q) => {
      const ans = opts.answers.find((a) => a.questionId === q.id)
      const studentAnswer = ans?.answerText || (ans?.selectedOption != null ? String(ans.selectedOption) : 'لم يجب')
      return `ID=${q.id}\nالسؤال: ${q.text}\nالنقاط: ${q.points}\nالإجابة النموذجية: ${q.modelAnswer || 'غير متاحة'}\nإجابة الطالب: ${studentAnswer}`
    }).join('\n---\n')}`
    let parsed: any = null
    try { parsed = await completionJson(system, prompt) } catch (e) { console.error('ai grading failed', e); throw aiUnavailableError() }
    const grades = Array.isArray(parsed?.grades) ? parsed.grades : []
    for (const q of openQuestions) {
      const g = grades.find((x: any) => String(x.questionId) === q.id)
      const pts = Math.max(0, Math.min(q.points, Number(g?.points ?? 0)))
      earned += pts
      perQuestion[q.id] = { points: pts, isCorrect: pts >= q.points * 0.6, feedback: String(g?.feedback || 'تم التصحيح آلياً وفق الإجابة النموذجية.').slice(0, 1000) }
    }
  }

  const score = Math.round((earned / total) * 100)
  const passedNow = score >= opts.passScore
  const revealAnswers = passedNow || isLastAttempt
  for (const q of opts.questions) {
    const entry = perQuestion[q.id]
    if (!entry) continue
    if (q.type === 'MCQ' || q.type === 'TF') {
      entry.feedback = entry.isCorrect
        ? 'إجابة صحيحة.'
        : revealAnswers
          ? `الإجابة غير صحيحة. الإجابة الصحيحة: ${mcqCorrectText.get(q.id) || 'غير محددة'}.`
          : 'إجابة غير صحيحة.'
    } else if (!revealAnswers) {
      // Belt and braces: even with the prompt rule above, never let an
      // explicit correct/model answer statement reach a student who still
      // has attempts left.
      entry.feedback = String(entry.feedback || '')
        .replace(/الإجابة الصحيحة\s*[:：]\s*[^.。\n]*/g, 'الإجابة الصحيحة محجوبة حتى تنهي محاولاتك')
        .replace(/الإجابة النموذجية\s*[:：]\s*[^.。\n]*/g, 'الإجابة النموذجية محجوبة حتى تنهي محاولاتك')
    }
  }
  const weak = Object.values(perQuestion).filter((g) => (g.points || 0) <= 0).length
  const feedback = score >= opts.passScore
    ? `أداء جيد. نتيجتك ${score}%. راجع الملاحظات التفصيلية لكل سؤال لتعزيز الإجابات.`
    : `تحتاج مراجعة. نتيجتك ${score}%. ركّز على الأسئلة التي فقدت فيها نقاطاً وعد إلى دليل الكتاب قبل إعادة المحاولة.`
  return { score, passed: score >= opts.passScore, feedback: weak ? `${feedback} عدد نقاط القصور الواضحة: ${weak}.` : feedback, perQuestion }
}
