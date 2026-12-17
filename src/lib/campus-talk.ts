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
  match: RegExp
  desk: Desk
  advice: string
  cards?: (card: Card) => boolean
  personal?: boolean
  showSupervisor?: boolean
}

// Keep tuition, eligibility and academic decisions outside the language layer.
// Only the session reader supplies facts. No provider receives a student's data.
const topics: Topic[] = [
  { match: /كلم[هة] (?:ال)?مرور|تسجيل الدخول|حسابي|عطل|لا يعمل|مش شغال|دعم فني/, desk: 'support',
    advice: 'استخدم استعادة كلمة المرور عند تعذّر الدخول. عند إبلاغ الدعم بالعطل اذكر الصفحة ورسالة الخطأ، واحتفظ بكلمة المرور ورمز التحقق لنفسك.' },
  { match: /تصعيد|شكوي|(?:تواصل مع |مكتب |^)الادار[هة](?:$|[؟?])|شكاي[هة]/, desk: 'administration',
    advice: 'افتح التواصل مع الأكاديمية واذكر المكتب الذي راجعته وما بقي دون حل. لم تُرسل شكوى من هذا الحوار.' },
  { match: /منح|اعفاء|تقسيط|اقساط|استرداد|استرجاع/, desk: 'finance-scholarships',
    advice: 'راجع خيارات طلب الالتحاق والفاتورة. تحتاج المنحة أو التقسيط أو الاسترداد إلى التحقق من أهليتك لدى الإدارة.' },
  { match: /فاتور|فواتير|ادفع|الدفع(?![هة])|دفعت(?!ي)|السداد|اسدد|سددت|رسوم|مبلغ|علي مصاري|invoice|payment/, desk: 'finance-scholarships',
    advice: 'راجع المبلغ وحالة الفاتورة في صفحة الدفع قبل أي سداد. لا يُعتمد الدفع من خلال هذا الحوار.',
    personal: true, cards: card => card.label === 'مراجعة الفاتورة' },
  { match: /التماس|اعتراض|تجديد|تمديد/, desk: 'exams-appeals',
    advice: 'افتح الفصل أو الامتحان المعني في برنامجك وراجع الخيارات المعروضة لحالتك. لا أستطيع تأكيد الأهلية من السؤال وحده.' },
  { match: /امتحان|اختبار|تقييم|محاول|exam/, desk: 'exams-appeals',
    advice: 'افتح تفاصيل التقييم لمعرفة الموعد والمحاولات قبل البدء. تظهر اختبارات المشرف في قسم الإشراف.',
    personal: true, cards: card => card.label === 'فتح التقييمات' },
  { match: /شهاد|تخرج/, desk: 'research',
    advice: 'راجع قسم الشهادات في لوحة الطالب للتحقق من حالة الإصدار وتنزيل الشهادة المتاحة.',
    cards: card => card.label === 'فتح الشهادات' },
  { match: /باحث|(?:^|\s)(?:ال)?بحث|بحوث|مناقش|رسال[هة] الماجستير|رسالتي|اطروح/, desk: 'research',
    advice: 'افتح برنامجك وراجع قسم الرسالة أو الشهادات المتاح لمرحلتك. تواصل مع الإدارة إذا احتجت قرارًا بشأن النشر أو الاعتماد.',
    cards: card => card.href.startsWith('/apply?program=') },
  { match: /نمط الدراس|انماط الدراس|الي[هة] الدراس|دراس[هة] ذاتي|الفرق بين.*(?:بشري|ذكاء)/, desk: 'admissions-officer',
    advice: 'اختر البرنامج في نموذج الالتحاق لمعرفة الأنماط المتاحة. في المسار الذاتي تتابع المواد مع المشرف الذكي، ومع المحاضر البشري ترتبط الدراسة بجدول الدفعة.' },
  { match: /محاضر|زوم|zoom|lecture|لقاء الدفعة/, desk: 'lecturer',
    advice: 'راجع الموعد وتعليمات الانضمام في محاضرات برنامجك. يظهر رابط الدخول هناك وفق صلاحية دفعتك.',
    personal: true, cards: card => card.label === 'فتح المحاضرات' },
  { match: /دفعتي|اسم الدفعة|جدول الدفعة/, desk: 'lecturer',
    advice: 'راجع جدول الدراسة في البرنامج لمعرفة مواعيد دفعتك.',
    personal: true, cards: card => card.label === 'جدول الدراسة' },
  { match: /مشرف|اشراف|supervisor/, desk: 'advisor',
    advice: 'افتح الإشراف في برنامجك. إذا توفرت المراسلة البشرية يمكنك كتابة سؤالك وإرساله هناك.',
    personal: true, showSupervisor: true },
  { match: /فصل|مقفل|مغلق|تقدمي|وحد[هة]|دروسي|جدول|دراستي|وين وصلت في دراستي/, desk: 'academic-supervisor',
    advice: 'راجع التقدم والنتيجة في لوحة البرنامج. إذا بقي الفصل مغلقًا، اسأل مشرفك عن سبب الإغلاق قبل تقديم التماس.' },
  { match: /طلبي|حال[هة] (?:ال)?طلب|تتبع|ناقص|نواقص|اوراقي|تم قبولي|قبلتوني/, desk: 'admissions-officer',
    advice: 'افتح تتبّع الطلب لمعرفة حالته والوثائق المطلوبة لاستكماله.',
    personal: true, cards: card => card.href === '/apply?tab=track' },
  { match: /برنامج|برامج|التحاق|قبول|تسجيل|اسجل|تخصص|وثائق|تقديم|اقدم|register/, desk: 'admissions-officer',
    advice: 'افتح طلب الالتحاق لمراجعة الشروط، ثم اختر نمط الدراسة وأرفق الوثائق من نموذج الالتحاق.',
    cards: card => card.href.startsWith('/apply?program=') },
]

export function answerCampusQuestion(query: Question, context: CampusContext) {
  const { programId } = query
  const selected = context.programs.find(p => p.id === programId)
  if (programId && !selected && !context.cards.some(card => card.programId === programId)) return null

  const text = normalize(query.question)
  const topic = topics.find(t => t.match.test(text))
  if (!topic) {
    const answer = /مرحبا|السلام عليكم|اهلا|صباح الخير|مساء الخير/.test(text)
      ? 'أهلًا بك في الأكاديمية! كيف أساعدك في زيارتك اليوم؟'
      : 'لم أتمكن من تحديد الخدمة. جرّب سؤالًا محددًا مثل «كيف أسجّل؟» أو «أين فاتورتي؟» أو «من مشرفي؟».'
    return { desk: query.desk, answer }
  }

  const { desk, advice } = topic
  if (topic.personal && !programId && context.programs.length > 1) {
    return { desk, answer: 'اختر البرنامج الذي تقصده ثم أعد السؤال حتى لا تختلط بيانات برامجك.' }
  }
  const program = selected ?? (!programId && context.programs.length === 1 ? context.programs[0] : undefined)
  if (topic.showSupervisor && program?.supervisor) {
    return { desk, answer: [program.title, 'المشرف المعيّن لك هو ' + program.supervisor + '.', advice].join('\n') }
  }

  // Public offers are independent of the active enrolment. Private records
  // must match an explicit selection; don't substitute another programme.
  const cards = context.cards.filter(card => card.desk === desk && topic.cards?.(card) &&
    (!programId || card.programId === programId || card.href.startsWith('/apply?program=')))
  const matches = cards.filter(card => card.title && text.includes(normalize(card.title)))
  const facts = (matches.length ? matches : cards).slice(0, 3)
    .map(card => [card.title, card.detail].filter(Boolean).join(' — '))
  if (topic.personal && !facts.length) {
    facts.push('لا تظهر لي بيانات مؤكدة لهذا السؤال في الجلسة الحالية.')
  }
  return { desk, answer: [...facts, advice].join('\n') }
}
