import { suggest, type CampusIntent } from './campus-intents'
import type { CampusContext } from './campus-context'

const desks = [
  'reception', 'admissions-officer', 'finance-scholarships', 'academic-supervisor',
  'advisor', 'lecturer', 'exams-appeals', 'research', 'administration', 'support',
] as const
type Desk = typeof desks[number]
type Question = { desk: Desk; question: string; programId?: string }
type Card = CampusContext['cards'][number]

function isDesk(value: unknown): value is Desk {
  return desks.some(desk => desk === value)
}

export function parseCampusQuestion(value: unknown): Question | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { desk: office, question, programId } = value as Record<string, unknown>
  const desk = office === 'faculty-exams' ? 'exams-appeals' : office
  if (!isDesk(desk) || typeof question !== 'string' || !question.trim() || question.length > 500) return null
  if (programId != null && (typeof programId !== 'string' || programId.length > 128)) return null
  return { desk, question: question.trim(), programId: programId?.trim() || undefined }
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـ]/g, '').replace(/ى/g, 'ي')
}

type Topic = {
  desk: Desk
  advice: string
  cards?: (card: Card) => boolean
  personal?: boolean
  showSupervisor?: boolean
}

// Keep tuition, eligibility and academic decisions outside the language layer.
// Only the session reader supplies facts. No provider receives a student's data.
function resolveTopic(intent: CampusIntent, text: string): Topic {
  switch (intent) {
    case 'bug':
    case 'login': return { desk: 'support',
      advice: 'استخدم استعادة كلمة المرور عند تعذّر الدخول. عند إبلاغ الدعم بالعطل اذكر الصفحة ورسالة الخطأ، واحتفظ بكلمة المرور ورمز التحقق لنفسك.' }
    case 'escalate': return { desk: 'administration',
      advice: 'افتح التواصل مع الأكاديمية واذكر المكتب الذي راجعته وما بقي دون حل. لم تُرسل شكوى من هذا الحوار.' }
    case 'scholarship': return { desk: 'finance-scholarships', cards: card => ['مراجعة المنحة', 'منحة ممتلئة'].includes(card.label),
        advice: 'تحقّق من انطباق المنحة وتوافر المقاعد في نموذج الطلب. عرض المنحة لا يحجز مقعدًا.' }
    case 'installments': return { desk: 'finance-scholarships',
      advice: 'راجع خيارات طلب الالتحاق والفاتورة. تحتاج المنحة أو التقسيط أو الاسترداد إلى التحقق من أهليتك لدى الإدارة.' }
    case 'pay': return { desk: 'finance-scholarships',
      advice: 'راجع المبلغ وحالة الفاتورة في صفحة الدفع قبل أي سداد. لا يُعتمد الدفع من خلال هذا الحوار.',
      personal: true, cards: card => card.label === 'مراجعة الفاتورة' }
    case 'appeal':
      if (/التماس|اعتراض/.test(text)) return { desk: 'exams-appeals', personal: true, cards: card => card.label.includes('التماس'),
      advice: 'استخدم «تحقّق من الفصول والامتحانات والاعتراضات» في مكتب الامتحانات لمراجعة أهلية الاعتراض وسجل الالتماسات. راجع أهلية إعادة التسليم في بطاقة الواجب.' }
      return { desk: 'exams-appeals',
      advice: 'راجع متطلبات الامتحان وأهلية الاعتراض من زر التحقق، وراجع مواعيدك ومحاولاتك في البرنامج نفسه.',
      personal: true, cards: card => card.label === 'فتح التقييمات' }
    case 'renew': return { desk: 'exams-appeals', personal: true, cards: card => card.label === 'فتح البرنامج' || card.label.includes('تجديد'),
        advice: 'راجع خيارات التجديد في صفحة البرنامج. يتوقف التجديد على حالة الفصل والمدة المتاحة.' }
    case 'attempts': return { desk: 'exams-appeals',
      advice: 'راجع متطلبات الامتحان وأهلية الاعتراض من زر التحقق، وراجع مواعيدك ومحاولاتك في البرنامج نفسه.',
      personal: true, cards: card => card.label === 'فتح التقييمات' }
    case 'certificates': return { desk: 'research', personal: true,
      advice: 'راجع قسم الشهادات في لوحة الطالب للتحقق من حالة الإصدار وتنزيل الشهادة المتاحة.',
      cards: card => card.label === 'فتح الشهادات' }
    case 'research':
      if (/باحث|اعتماد/.test(text)) return { desk: 'research',
        advice: 'راجع شروط اعتماد الباحث في خدمة الأبحاث، وافتح الطلب إذا كان التقديم متاحًا.',
        cards: card => card.href.startsWith('/apply?program=') }
      return { desk: 'research', personal: true,
        advice: 'افتح قسم بحث التخرج في برنامجك لمتابعة الرسالة والمناقشة.',
        cards: card => card.href.includes('tab=thesis') }
    case 'mode': return { desk: 'admissions-officer',
      advice: 'اختر البرنامج في نموذج الالتحاق لمعرفة الأنماط المتاحة. في المسار الذاتي تتابع المواد مع المشرف الذكي، ومع المحاضر البشري ترتبط الدراسة بجدول الدفعة.' }
    case 'lecture':
      if (/دفعتي|اسم الدفعة|جدول الدفعة/.test(text) && !/محاضر|زوم|zoom|lecture/.test(text)) return { desk: 'lecturer',
      advice: 'راجع جدول الدراسة في البرنامج لمعرفة مواعيد دفعتك.',
      personal: true, cards: card => card.label === 'جدول الدراسة' }
      return { desk: 'lecturer',
      advice: 'راجع الموعد وتعليمات الانضمام في محاضرات برنامجك. يظهر رابط الدخول هناك وفق صلاحية دفعتك.',
      personal: true, cards: card => card.label === 'فتح المحاضرات' }
    case 'contact': return { desk: 'advisor',
      advice: 'افتح الإشراف في برنامجك. إذا توفرت المراسلة البشرية يمكنك كتابة سؤالك وإرساله هناك.',
    personal: true, showSupervisor: true }
    case 'semester-two':
    case 'progress': return { desk: 'academic-supervisor', personal: true, cards: () => true,
      advice: 'افتح «تحقّق من الفصول والامتحانات والاعتراضات» في المكتب لمراجعة التقدّم وأسباب إغلاق الفصل.' }
    case 'status': return { desk: 'admissions-officer',
      advice: 'افتح تتبّع الطلب لمعرفة حالته والوثائق المطلوبة لاستكماله.',
      personal: true, cards: card => card.href === '/apply?tab=track' }
    case 'register': return { desk: 'admissions-officer',
      advice: 'افتح طلب الالتحاق لمراجعة الشروط، ثم اختر نمط الدراسة وأرفق الوثائق من نموذج الالتحاق.',
      cards: card => card.href.startsWith('/apply?program=') }
  }
}

export function answerCampusQuestion(query: Question, context: CampusContext) {
  const { programId } = query
  const selected = context.programs.find(p => p.id === programId)
  if (programId && !selected && !context.cards.some(card => card.programId === programId)) return null

  const text = normalize(query.question)
  const intent = suggest(query.question)[0]?.id
  if (!intent) {
    const answer = /مرحبا|السلام عليكم|اهلا|صباح الخير|مساء الخير/.test(text)
      ? 'أهلًا بك في الأكاديمية! كيف أساعدك في زيارتك اليوم؟'
      : 'لم أتمكن من تحديد الخدمة. جرّب سؤالًا محددًا مثل «كيف أسجّل؟» أو «أين فاتورتي؟» أو «من مشرفي؟».'
    return { desk: query.desk, answer }
  }

  const topic = resolveTopic(intent, text)
  const { desk, advice } = topic
  if (topic.personal && !programId && context.programs.length > 1) {
    return { desk, intent, answer: 'اختر البرنامج الذي تقصده ثم أعد السؤال حتى لا تختلط بيانات برامجك.' }
  }
  const program = selected ?? (!programId && context.programs.length === 1 ? context.programs[0] : undefined)
  if (program && 'applicantOnly' in program && program.applicantOnly &&
      ['progress', 'semester-two', 'lecture', 'contact', 'appeal', 'attempts', 'renew'].includes(intent)) {
    return { desk: 'admissions-officer' as const, intent: 'status' as const, answer: 'تابع طلب التحاقك أولًا. لا يظهر تسجيل دراسي لهذا البرنامج بعد.' }
  }
  if (topic.showSupervisor && program?.supervisor) {
    return { desk, intent, answer: [program.title, 'المشرف المعيّن لك هو ' + program.supervisor + '.', advice].join('\n') }
  }

  // Public offers are independent of the active enrolment. Private records
  // must match an explicit selection; don't substitute another programme.
  const topicCards = context.cards.filter(card => card.desk === desk && topic.cards?.(card))
  const cards = topicCards.filter(card => {
    if (!programId || card.programId === programId) return true
    if (intent === 'scholarship') return !card.programId
    return (intent === 'register' || intent === 'research') && card.href.startsWith('/apply?program=')
  })
  // Resolve names before the programme filter. A longer campaign name
  // must not match a shorter campaign merely because the latter is in scope.
  const mentioned = new Set<string>()
  if (intent === 'scholarship') {
    const names = [...new Set(topicCards.map(card => normalize(card.title)).filter(Boolean))]
      .sort((a, b) => b.length - a.length)
    const word = (char: string) => /[\p{L}\p{N}_]/u.test(char)
    let remaining = text
    for (const name of names) {
      let cursor = 0
      let start: number
      while ((start = remaining.indexOf(name, cursor)) >= 0) {
        const end = start + name.length
        const previous = remaining[start - 1] || ''
        const beginsWord = !word(previous) || (/[وف]/u.test(previous) && !word(remaining[start - 2] || ''))
        if (beginsWord && !word(remaining[end] || '')) {
          mentioned.add(name)
          remaining = remaining.slice(0, start) + '\u0000' + remaining.slice(end)
          cursor = start + 1
        } else cursor = end
      }
    }
  }
  const matches = cards.filter(card => card.title && (intent === 'scholarship'
    ? mentioned.has(normalize(card.title))
    : text.includes(normalize(card.title))))
  const candidates = mentioned.size || matches.length ? matches : cards
  const grantOpen = (card: CampusContext['cards'][number]) => card.label === 'مراجعة المنحة'
  // Count availability against the full matching set, before limiting display.
  // For a named grant, prioritize open places only within that campaign.
  const ranked = intent === 'scholarship'
    ? [...candidates.filter(grantOpen), ...candidates.filter(card => !grantOpen(card))]
    : candidates
  const relevant = ranked.slice(0, intent === 'scholarship' ? 8 : 3)
  const facts = relevant
    .map(card => [card.title, card.detail].filter(Boolean).join(' — '))
  if (intent === 'scholarship') {
    if (context.grantStatus === 'unverified') facts.push('تعذّر التحقق من كل المنح الآن. راجع نموذج الطلب أو أعد المحاولة.')
    else if (context.grantStatus === 'verified' && !candidates.some(grantOpen)) {
      const title = programId && (selected?.title || context.cards.find(card =>
        card.programId === programId && card.desk === 'admissions-officer' && card.label === 'فتح طلب الالتحاق',
      )?.title)
      if (mentioned.size && !matches.length) facts.push('لا تظهر المنحة المذكورة للبرنامج المحدد.')
      else if (matches.length) facts.push('المنحة المذكورة ليست متاحة حاليًا.')
      else if (title) facts.push('لا تظهر منح متاحة حاليًا لبرنامج «' + title + '».')
      else if (programId) facts.push('لا تظهر منح متاحة حاليًا للبرنامج المحدد.')
      else facts.push('لا تظهر منح عامة متاحة حاليًا في الأكاديمية.')
    }
    if (candidates.length > relevant.length) facts.push('لمراجعة بقية العروض افتح صفحة طلب الالتحاق.')
  }
  if (topic.personal && !facts.length) {
    facts.push('لا تظهر لي بيانات مؤكدة لهذا السؤال في الجلسة الحالية.')
  }
  const actions = relevant.map(({ href, label, title }) => ({
    href, label: relevant.length > 1 ? label + ' · ' + title : label,
  }))
  const researcher = intent === 'research' && /باحث|اعتماد/.test(text)
  return { desk, intent, actions, researcher, answer: [...facts, advice].join('\n') }
}
