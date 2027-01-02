import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { directory } from '../../src/components/campus/campus-data'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import type { CampusContext } from '../../src/lib/campus-context'

// Haris order 2026-12-19: no canned replies. Every ready question answers
// from live context; a record holder never sees preview text.
const previewTexts = ['مسار معاينة', 'اختر البرنامج في لوحتك وراجع الأقسام المتاحة حسب مرحلتك',
  'لا تظهر لي بيانات مؤكدة', 'لم أتمكن من تحديد الخدمة']

const offer = { desk: 'admissions-officer', programId: 'p1', title: 'دبلوم الإدارة',
  detail: 'التقديم مفتوح · الرسوم 1200 دولار', label: 'فتح طلب الالتحاق', href: '/apply?program=p1' }
const modeCard = { desk: 'admissions-officer', programId: 'p1', title: 'دبلوم الإدارة',
  detail: 'الذاتي يبدأ فورًا · الدفعة «دفعة يناير» قيد التجميع · المقاعد المتبقية 4 من 15',
  label: 'أنماط الدراسة والدفعة', href: '/apply?program=p1' }
const grant = { desk: 'finance-scholarships', programId: 'p1', title: 'منحة التفوق',
  detail: 'دبلوم الإدارة · خصم 25٪ · مقاعد متبقية 3', label: 'مراجعة المنحة', href: '/apply?program=p1' }
const access = [
  { desk: 'reception', title: 'الصوت الحي', detail: 'غير مفعّل لحسابك · 5 دولار لمدة 30 يوم',
    label: 'حالة الصوت الحي', href: '/campus' },
  { desk: 'reception', title: 'اشتراك المكتبة', detail: 'اشتراكك مفعّل · 10 دولار لمدة 30 يوم',
    label: 'حالة اشتراك المكتبة', href: '/campus' },
]
const guest: CampusContext = { name: null, programs: [], grantStatus: 'verified',
  cards: [offer, modeCard, grant, ...access] }
const active: CampusContext = { name: 'طالب نشط', grantStatus: 'verified',
  programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: 'د. مشرفة', state: 'active', studyMode: 'HUMAN_LECTURER' }],
  cards: [offer, modeCard, grant, ...access,
    { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة AACT-INV-1', detail: 'المتبقي 300 دولار · غير مدفوعة', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments&invoice=1' },
    { desk: 'finance-scholarships', programId: 'p1', title: 'دبلوم الإدارة', detail: 'حالة طلب التقسيط: مقبول · الدفعة الأولى المعتمدة 200 دولار', label: 'حالة التقسيط', href: '/dashboard?tab=payments' },
    { desk: 'lecturer', programId: 'p1', title: 'محاضرة الأزمات', detail: 'غدًا 7 مساءً بتوقيت غزة', label: 'فتح المحاضرات', href: '/dashboard/program/p1?tab=lectures' },
    { desk: 'academic-supervisor', programId: 'p1', title: 'دبلوم الإدارة', detail: 'أنجزت 6 من 10 وحدة معتمدة (60٪) · المتبقي 4، أولها «التخطيط» في الفصل 1', label: 'تقدّمي في الوحدات', href: '/dashboard/program/p1' },
    { desk: 'exams-appeals', programId: 'p1', title: 'دبلوم الإدارة', detail: 'تنتهي مدة الدراسة في 1 مارس · آخر التماس: الفصل 1 · قيد المراجعة', label: 'حالة الفصل والالتماس', href: '/dashboard/program/p1' },
    { desk: 'research', programId: 'p1', title: 'دبلوم الإدارة', detail: 'مطلوب تعديل البحث', label: 'بحث التخرج', href: '/dashboard/program/p1?tab=thesis' },
  ] }
const waiting: CampusContext = { name: 'طالب منتظر', grantStatus: 'verified',
  programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: null, applicantOnly: true, state: 'waiting', studyMode: 'HUMAN_LECTURER' }],
  cards: [offer, modeCard, grant, ...access,
    { desk: 'admissions-officer', programId: 'p1', title: 'دبلوم الإدارة', detail: 'مقعد انتظار بانتظار إطلاق الدفعة', label: 'تتبّع الطلب', href: '/apply?tab=track' },
    { desk: 'admissions-officer', programId: 'p1', title: 'دبلوم الإدارة', detail: 'قبل إطلاق دفعتك يمكنك التحويل مجانًا إلى الدراسة الذاتية في نفس البرنامج فقط', label: 'التحويل مجانًا إلى الدراسة بالذكاء الاصطناعي', href: '/dashboard' },
  ] }
const graduate: CampusContext = { name: 'خريج', grantStatus: 'verified',
  programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: null, state: 'GRADUATED' }],
  cards: [offer, modeCard, grant, ...access,
    { desk: 'lecturer', programId: 'p1', title: 'دبلوم الإدارة', detail: 'برنامجك مكتمل، فلا محاضرات قادمة مرتبطة بهذا التسجيل', label: 'حالة المحاضرات', href: '/dashboard/program/p1' },
    { desk: 'research', programId: 'p1', title: 'دبلوم الإدارة', detail: 'اعتُمدت النتيجة', label: 'بحث التخرج', href: '/dashboard/program/p1?tab=thesis' },
    { desk: 'research', programId: 'p1', title: 'دبلوم الإدارة', detail: 'شهادة صادرة · رقمها AACT-C-2026-00001 · التقدير ممتاز', label: 'فتح الشهادات', href: '/dashboard?tab=certs' },
  ] }
const graduateNoThesis: CampusContext = { ...graduate,
  cards: graduate.cards.filter(c => c.label !== 'بحث التخرج') }
const multi: CampusContext = { ...active,
  programs: [...active.programs, { id: 'p2', title: 'ماجستير التسويق', supervisor: 'د. آخر' }] }

const actors: [string, CampusContext][] = [['guest', guest], ['active', active],
  ['waiting', waiting], ['graduate', graduate], ['graduate-no-thesis', graduateNoThesis], ['multi', multi]]

describe('grounded campus replies (no canned templates)', () => {
  test('every ready question × every actor answers without preview text', () => {
    for (const [actor, context] of actors)
      for (const office of directory)
        for (const topic of office.topics) {
          const reply = answerCampusQuestion(
            { desk: office.id as 'reception', question: topic.question,
              programId: context.programs.length ? 'p1' : undefined }, context)!
          expect(reply, actor + '/' + office.id + '/' + topic.id).toBeTruthy()
          for (const text of previewTexts)
            expect(reply.answer, actor + '/' + office.id + '/' + topic.id).not.toContain(text)
          expect(reply.answer.length, actor + '/' + office.id + '/' + topic.id).toBeGreaterThan(40)
        }
  })

  test('graduate composite question answers all three sections from record', () => {
    const reply = answerCampusQuestion({ desk: 'academic-supervisor',
      question: 'ماذا عن المحاضرات والرسالة والشهادة؟', programId: 'p1' }, graduate)!
    expect(reply.answer).toContain('1) المحاضرات')
    expect(reply.answer).toContain('برنامجك مكتمل')
    expect(reply.answer).toContain('2) الرسالة والبحث')
    expect(reply.answer).toContain('اعتُمدت النتيجة')
    expect(reply.answer).toContain('3) الشهادة')
    expect(reply.answer).toContain('AACT-C-2026-00001')
    expect(reply.answer).toContain('ممتاز')
    expect(reply.actions?.some(a => a.href.includes('researcher'))).toBe(false)
  })

  test('graduate without thesis record gets explicit absence, not a template', () => {
    const reply = answerCampusQuestion({ desk: 'academic-supervisor',
      question: 'ماذا عن المحاضرات والرسالة والشهادة؟', programId: 'p1' }, graduateNoThesis)!
    expect(reply.answer).toContain('لا تسليم رسالة')
    expect(reply.answer).toContain('AACT-C-2026-00001')
  })

  test('free composite question keeps every topic', () => {
    const reply = answerCampusQuestion({ desk: 'reception',
      question: 'شو وضع فاتورتي والمنح وتقدمي؟', programId: 'p1' }, active)!
    expect(reply.answer).toContain('فاتورة AACT-INV-1')
    expect(reply.answer).toContain('منحة التفوق')
    expect(reply.answer).toContain('60٪')
  })

  test('missing facts are grounded: mode, installments, progress, appeal', () => {
    const ask = (question: string, context = active) =>
      answerCampusQuestion({ desk: 'reception', question, programId: 'p1' }, context)!.answer
    expect(ask('ما الفرق بين أنماط الدراسة؟')).toContain('المحاضر البشري')
    expect(ask('ما الفرق بين أنماط الدراسة؟')).toContain('المقاعد المتبقية 4')
    expect(ask('هل يمكنني التقسيط أو الاسترداد؟')).toContain('مقبول')
    expect(ask('هل يمكنني التقسيط أو الاسترداد؟')).toContain('300 دولار')
    expect(ask('أين وصلت في دراستي؟')).toContain('6 من 10')
    expect(ask('كيف أقدم التماسًا؟')).toContain('قيد المراجعة')
    expect(ask('عندي سؤال عن الدرس')).toContain('التخطيط')
  })

  test('voice and library answers read settings and entitlement cards', () => {
    const ask = (question: string) =>
      answerCampusQuestion({ desk: 'reception', question, programId: 'p1' }, active)!.answer
    expect(ask('كيف أشترك بالصوت الحي؟')).toContain('5 دولار')
    expect(ask('شو وضع اشتراك المكتبة؟')).toContain('اشتراكك مفعّل')
  })

  test('visitor and where answers differ for guest vs record holder', () => {
    const guestVisitor = answerCampusQuestion(
      { desk: 'reception', question: 'أنا زائر، ماذا يظهر لي؟' }, guest)!.answer
    expect(guestVisitor).toContain('منحة التفوق')
    const holderVisitor = answerCampusQuestion(
      { desk: 'reception', question: 'أنا زائر، ماذا يظهر لي؟', programId: 'p1' }, graduate)!.answer
    expect(holderVisitor).toContain('خريج')
    const where = answerCampusQuestion(
      { desk: 'reception', question: 'أين أذهب لسؤالي؟', programId: 'p1' }, active)!.answer
    expect(where).toContain('فاتورة AACT-INV-1')
  })

  test('unknown question guides from record; multi-program lists programmes', () => {
    const unknown = answerCampusQuestion(
      { desk: 'reception', question: 'سؤال غامض تمامًا', programId: 'p1' }, active)!.answer
    expect(unknown).not.toContain('من سجلك')
    expect(unknown).toContain('مراجعة بشرية')
    const choose = answerCampusQuestion(
      { desk: 'academic-supervisor', question: 'ماذا عن المحاضرات والرسالة والشهادة؟' }, multi)!.answer
    expect(choose).toContain('ماجستير التسويق')
  })

  test('applicant gate answers scholarship by name, never swallows it', () => {
    const reply = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'شو في منح لبرنامجي؟', programId: 'p1' }, waiting)!
    expect(reply.answer).toContain('منحة التفوق')
    expect(reply.answer).toContain('خصم 25٪')
    expect(reply.answer).not.toContain('بانتظار إطلاق الدفعة')
  })

  test('waiting finance reply answers grants and invoices without stacking account state', () => {
    const financeWaiting: CampusContext = { ...waiting, grantStatus: 'verified',
      cards: waiting.cards.filter(c => c.label !== 'مراجعة المنحة') }
    const grantsOnly = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'هل توجد منح أو إعفاءات؟', programId: 'p1' }, financeWaiting)!
    expect(grantsOnly.answer).toContain('لا تظهر منحة متاحة حاليًا لهذا البرنامج')
    expect(grantsOnly.answer).not.toContain('التحويل مجانًا')
    expect(grantsOnly.answer).not.toContain('مقعد انتظار')
    expect(grantsOnly.answer).not.toContain('بانتظار إطلاق الدفعة')

    const both = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'شو في منح وشو فواتيري؟', programId: 'p1' },
      { ...waiting, cards: [...waiting.cards,
        { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة AACT-INV-9',
          detail: 'دبلوم الإدارة · رسوم دراسية · الإجمالي 1200.00 USD · المدفوع 0.00 USD · المتبقي 1200.00 USD · غير مدفوعة · الاستحقاق: غير مسجل',
          label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments&invoice=AACT-INV-9' }] })!
    expect(both.answer.indexOf('منحة التفوق')).toBeLessThan(both.answer.indexOf('فاتورة AACT-INV-9'))
    expect(both.answer).toContain('المتبقي 1200.00 USD')
    expect(both.answer).not.toContain('التحويل مجانًا')
    expect(both.answer).not.toContain('مقعد انتظار')

    const noInvoices = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'شو فواتيري؟', programId: 'p1' }, waiting)!
    expect(noInvoices.answer).toContain('لم تظهر فاتورة مسجلة لحسابك في هذا البرنامج')
    expect(noInvoices.answer).not.toContain('التحويل مجانًا')
    expect(noInvoices.answer).not.toContain('منحة التفوق')
  })

  test('waiting follow-ups inherit grant/invoice topic, compound keeps payment part', () => {
    const grantFollow = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'طيب كيف أقدّم عليها؟', programId: 'p1' }, waiting, 'شو في منح متاحة لبرنامجي؟')!
    expect(grantFollow.intent).toContain('scholarship')
    expect(grantFollow.answer).toContain('منحة التفوق')
    expect(grantFollow.answer).toContain('لا تُعِد تقديمه')
    expect(grantFollow.answer).not.toContain('بانتظار إطلاق الدفعة')

    const withBill: CampusContext = { ...waiting, cards: [...waiting.cards,
      { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة AACT-INV-9',
        detail: 'دبلوم الإدارة · الإجمالي 1200.00 USD · المتبقي 1200.00 USD · غير مدفوعة',
        label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments&invoice=AACT-INV-9' }] }
    const invoiceFollow = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'طيب قديش؟', programId: 'p1' }, withBill, 'شو فواتيري؟')!
    expect(invoiceFollow.intent).toContain('payment-history')
    expect(invoiceFollow.answer).toContain('المتبقي 1200.00 USD')
    expect(invoiceFollow.answer).not.toContain('بانتظار إطلاق الدفعة')

    const compound = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'هل المنحة بتغطي الرسوم كلها ولا لازم أدفع؟', programId: 'p1' }, withBill)!
    expect(compound.answer).toContain('منحة التفوق')
    expect(compound.answer).toContain('فاتورة AACT-INV-9')
    expect(compound.answer).toContain('لا يظهر في سجلك إعفاء مؤكد يغطي الرسوم كلها')

    // Desk or programme change must not carry the old inference, and an
    // ambiguous reference asks one clarification instead of payment status.
    const deskChange = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'طيب قديش؟', programId: 'p1' }, withBill, 'شو فواتيري؟')!
    expect(deskChange.intent).toBe('clarify')
    expect(deskChange.answer).not.toContain('AACT-INV-9')
    const programChange = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'طيب كيف أقدّم عليها؟', programId: 'p1' },
      { ...waiting, programs: [...waiting.programs,
        { id: 'p2', title: 'ماجستير التسويق', supervisor: null }] },
      'شو في منح متاحة لماجستير التسويق؟')!
    expect(programChange.intent).toBe('clarify')
    expect(programChange.answer).not.toContain('منحة التفوق')
    const ambiguous = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'طيب قديش؟', programId: 'p1' }, waiting)!
    expect(ambiguous.intent).toBe('clarify')
    expect(ambiguous.answer).toContain('حدّد إن قصدك المنحة ولا الفاتورة')
    expect(ambiguous.answer).not.toContain('بانتظار إطلاق الدفعة')
  })

  test('waiting exam-attempts question starts with exams, no switch, no invented zero', () => {
    const reply = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'كم محاولة امتحان عندي؟', programId: 'p1' }, waiting)!
    expect(reply.desk).toBe('exams-appeals')
    expect(reply.intent).toBe('attempts')
    expect(reply.answer.startsWith('الامتحانات والالتماسات')).toBe(true)
    expect(reply.answer).not.toContain('التحويل مجانًا')
    expect(reply.answer).not.toMatch(/(^|\s)0(\s|$)/)
  })

  test('abu musab criterion: changing the question changes the waiting reply', () => {
    const notice = waiting.cards.find(c => c.label === 'تتبّع الطلب')!.detail
    const withBill: CampusContext = { ...waiting, cards: [...waiting.cards,
      { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة AACT-INV-9',
        detail: 'دبلوم الإدارة · الإجمالي 1200.00 USD · المتبقي 1200.00 USD · غير مدفوعة',
        label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments&invoice=AACT-INV-9' }] }
    const appointment = answerCampusQuestion({ desk: 'admissions-officer',
      question: 'متى موعد إطلاق الدفعة؟', programId: 'p1' }, waiting)!
    expect(appointment.intent).toContain('appointment')
    expect(appointment.answer).toContain('لا يظهر عندي موعد مؤكد')
    expect(appointment.answer).not.toContain('لا يوجد موعد')
    expect(appointment.answer).toContain('سيصلك إشعار')
    expect(appointment.answer).not.toContain(notice)
    const announced = answerCampusQuestion({ desk: 'admissions-officer',
      question: 'متى موعد إطلاق الدفعة؟', programId: 'p1' },
      { ...waiting, cards: waiting.cards.map(c => c.label === 'أنماط الدراسة والدفعة'
        ? { ...c, detail: c.detail + ' · موعد الدفعة 15 يناير 2027' } : c) })!
    expect(announced.answer).toContain('15 يناير 2027')
    expect(announced.answer).not.toContain('لا يظهر عندي موعد مؤكد')
    const invoices = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'شو فواتيري؟', programId: 'p1' }, withBill)!
    expect(invoices.answer).toContain('فاتورة AACT-INV-9')
    expect(invoices.answer).toContain('المتبقي 1200.00 USD')
    expect(invoices.answer).not.toContain('موعد إطلاق')
    expect(invoices.answer).not.toContain(notice)
    const exam = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'كم محاولة امتحان عندي؟', programId: 'p1' }, waiting)!
    expect(exam.answer).toContain('غير مفتوح لك بعد')
    expect(exam.answer).toContain('لا يظهر سجل محاولات')
    expect(exam.answer).not.toContain(notice)
    expect(new Set([appointment.answer, invoices.answer, exam.answer]).size).toBe(3)
    // A follow-up in the same round inherits its topic, not a clarification
    // and not the static waiting notice.
    const examFollow = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'طيب متى بيفتح؟', programId: 'p1' }, waiting, 'كم محاولة امتحان عندي؟')!
    expect(examFollow.intent).toContain('attempts')
    expect(examFollow.answer).toContain('غير مفتوح لك بعد')
    expect(examFollow.answer).toContain('لا يظهر عندي موعد مؤكد')
    expect(examFollow.answer).not.toContain('على شو بتسأل')
    const appointmentFollow = answerCampusQuestion({ desk: 'admissions-officer',
      question: 'وبعدين شو بصير؟', programId: 'p1' }, waiting, 'متى موعد إطلاق الدفعة؟')!
    expect(appointmentFollow.intent).toContain('appointment')
    expect(appointmentFollow.answer).toContain('سيصلك إشعار')
    expect(appointmentFollow.answer).not.toContain('على شو بتسأل')
    // The same attempts question for an active account reads its real balance.
    const activeExam = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'كم محاولة بقيت لي؟', programId: 'p1' },
      { ...active, cards: [...active.cards,
        { desk: 'exams-appeals', programId: 'p1', title: 'دبلوم الإدارة',
          detail: 'رصيد محاولاتك المتبقي 2 محاولة', label: 'امتحانات البرنامج',
          href: '/dashboard/program/p1?section=exams' }] })!
    expect(activeExam.answer).toContain('رصيد محاولاتك المتبقي 2 محاولة')
    expect(activeExam.answer).not.toContain('غير مفتوح لك بعد')
  })

  test('grant list does not append the full procedure unless asked how', () => {
    const list = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'شو في منح متاحة؟' }, guest)!
    expect(list.answer).toContain('منحة التفوق')
    expect(list.answer).not.toContain('تفقّد بريدك')
    const how = answerCampusQuestion({ desk: 'finance-scholarships',
      question: 'كيف أستفيد من المنحة وأدخل الكود؟' }, guest)!
    expect(how.answer).toContain('الكود')
  })

  test('composite keeps scholarship section for an active student', () => {
    const reply = answerCampusQuestion({ desk: 'reception',
      question: 'شو وضع المنح والمحاضرات؟', programId: 'p1' }, active)!
    expect(reply.answer).toContain('المنح')
    expect(reply.answer).toContain('منحة التفوق')
    expect(reply.answer).toContain('المحاضرات')
  })

  test('signed-in exam steps never say log in', () => {
    const reply = answerCampusQuestion({ desk: 'exams-appeals',
      question: 'كيف أقدم امتحان؟', programId: 'p1' }, active)!
    expect(reply.answer).not.toContain('سجّل الدخول بحساب الطالب')
  })

  test('matrix routing: staff, unverified, guest appeal, graduate desks', () => {
    const staff: CampusContext = { name: 'مشرف', role: 'SUPERVISOR', programs: [], grantStatus: 'verified',
      staffSummary: 'عدد طلابك بتسجيلات جارية 3', cards: [offer, grant],
      staffFacts: { finance: 'فواتير طلابك المعلقة 2', certificates: 'شهادات طلابك 1', appeals: 'التماسات طلابك 1' } }
    const fin = answerCampusQuestion({ desk: 'reception', question: 'شو وضع فواتير طلابي؟' }, staff)!
    expect(fin.desk).toBe('finance-scholarships')
    expect(fin.answer).toContain('فواتير طلابك المعلقة 2')
    expect(fin.answer).not.toContain('شهادات طلابك')
    const unverified: CampusContext = { name: 'غير مؤكد', role: 'UNVERIFIED', programs: [], grantStatus: 'verified', cards: [offer, grant] }
    expect(answerCampusQuestion({ desk: 'reception', question: 'شو في منح؟' }, unverified)!.answer).toContain('منحة التفوق')
    expect(answerCampusQuestion({ desk: 'reception', question: 'فاتورتي كم؟' }, unverified)!.intent).toBe('verify-email')
    const appeal = answerCampusQuestion({ desk: 'reception', question: 'بدي التماس' }, guest)!
    expect(appeal.desk).toBe('exams-appeals')
    const gradLecture = answerCampusQuestion({ desk: 'reception', question: 'محاضرتي متى؟', programId: 'p1' }, graduate)!
    expect(gradLecture.desk).toBe('lecturer')
    expect(gradLecture.answer).toContain('تخرجت')
    const applicantSupport = answerCampusQuestion({ desk: 'reception', question: 'حسابي ما بيفتح', programId: 'p1' }, waiting)!
    expect(applicantSupport.desk).toBe('support')
  })

  test('source guards: no canned answers, FAQ after facts, buttons from record', () => {
    const data = readFileSync('src/components/campus/campus-data.ts', 'utf8')
    expect(data).not.toContain('مسار معاينة')
    expect(data).not.toMatch(/answer:\s*preview/)
    const talk = readFileSync('src/lib/campus-talk.ts', 'utf8')
    expect(talk).not.toContain('shortcut.answer')
    const route = readFileSync('src/app/api/campus/talk/route.ts', 'utf8')
    expect(route).not.toContain('من إدارة المكتب\\n'+"'+approved.a")
    expect(route).toContain('composeCampusReply')
    const desk = readFileSync('src/components/campus/CampusDesk.tsx', 'utf8')
    expect(desk).not.toContain('services[intent]')
    const agent = readFileSync('src/lib/campus-agent.ts', 'utf8')
    expect(agent).not.toContain('office.topics.some')
    expect(agent).not.toContain("'\\n\\nشرح إضافي\\n'")
    expect(agent).toContain('الرد الظاهر الوحيد')
  })
})

test('appeals follow the selected semester record independently of dashboard button text', () => {
  for (const label of ['فتح لوحة البرنامج', 'عرض حالة الطلب']) {
    const appeal = { desk:'exams-appeals', programId:'p1', title:'دبلوم الإدارة', label,
      recordType:'semester-appeals' as const, href:'/dashboard/program/p1', detail:'التماس الفصل 1 · قيد المراجعة · مهلة البت حتى 10 مارس' }
    const data: CampusContext = { ...active, role:'STUDENT', cards:[
      ...active.cards.filter(card => card.desk !== 'exams-appeals'), appeal,
      { ...appeal, recordType:undefined, label:'امتحانات البرنامج', detail:'محاولة واحدة', href:'/dashboard/program/p1?section=exams' },
      { ...appeal, programId:'p2', href:'/dashboard/program/p2', detail:'برنامج آخر' },
      { ...appeal, recordType:undefined, detail:'سجل غير مرتبط' },
    ] }
    for (const question of ['كم محاولة بقيت لي؟','كيف أقدم التماسًا؟','محاضراتي والتماساتي']) {
      const reply=answerCampusQuestion({desk:'exams-appeals',question,programId:'p1'},data)!
      expect(reply.answer,question).toContain('مهلة البت حتى 10 مارس')
      if (question === 'كيف أقدم التماسًا؟') expect(reply.answer.split('\n')[1]).toContain('مهلة البت')
      if (question === 'كم محاولة بقيت لي؟') expect(reply.answer.split('\n')[1]).toContain('محاولة واحدة')
      expect(reply.answer).not.toContain('برنامج آخر')
      expect(reply.answer).not.toContain('سجل غير مرتبط')
      expect(reply.actions?.some(action => action.href === appeal.href)).toBe(true)
    }
  }
})

test('15-role audit routing defects stay fixed in campus-talk', () => {
  // 1) Waiting student asking the mode difference gets the mode answer,
  //    not the lecturer desk just because «المحاضر البشري» matched.
  const mode = answerCampusQuestion({ desk: 'reception',
    question: 'ما الفرق بين الدراسة الذاتية والمحاضر البشري؟', programId: 'p1' }, waiting)!
  expect(mode.intent).toContain('mode')
  expect(mode.desk).not.toBe('lecturer')
  expect(mode.answer).toContain('تبدأ فورًا')
  expect(mode.answer).toContain('ينتظر إطلاق الدفعة')

  // 2) Waiting student asking for a unit explanation gets a lesson reply
  //    naming the unit, not the waiting-status card.
  const lesson = answerCampusQuestion({ desk: 'lecturer',
    question: 'اشرحلي وحدة التعلم النشط', programId: 'p1' }, waiting)!
  expect(lesson.intent).toContain('lesson')
  expect(lesson.answer).toContain('التعلم النشط')
  expect(lesson.answer).not.toContain('مقعد انتظار')

  // 3+4) The typo «اللمتحاناتلي» is an exams question for waiting and
  //      active alike: no grant/invoice clarification, no invoice leak.
  const waitingTypo = answerCampusQuestion({ desk: 'exams-appeals',
    question: 'شو اخبار اللمتحاناتلي؟', programId: 'p1' }, waiting)!
  expect(waitingTypo.desk).toBe('exams-appeals')
  expect(waitingTypo.intent).not.toContain('clarify')
  expect(waitingTypo.answer).toContain('الامتحان غير مفتوح')
  expect(waitingTypo.answer).not.toContain('المنحة ولا الفاتورة')
  const activeTypo = answerCampusQuestion({ desk: 'exams-appeals',
    question: 'شو اخبار اللمتحاناتلي؟', programId: 'p1' }, active)!
  expect(activeTypo.desk).toBe('exams-appeals')
  expect(activeTypo.intent).not.toBe('unknown')
  expect(activeTypo.answer).not.toContain('AACT-INV-1')

  // 5) A signed-in active student asking for support is not sent to
  //    email verification.
  const support = answerCampusQuestion({ desk: 'reception',
    question: 'أحتاج دعمًا', programId: 'p1' }, { ...active, role: 'STUDENT' })!
  expect(support.desk).toBe('support')
  expect(support.intent).not.toBe('login')
  expect(support.answer).not.toContain('فعّل بريدك')
  expect(support.answer).not.toContain('تأكيد البريد')

  // 6) An expired student asking to renew hears about expiry/renewal,
  //    not an empty appeal absence.
  const expired: CampusContext = { name: 'منتهي', role: 'STUDENT', grantStatus: 'verified',
    programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: null, state: 'EXPIRED' }],
    cards: [...access,
      { desk: 'academic-supervisor', programId: 'p1', title: 'دبلوم الإدارة',
        detail: 'انتهت مدة الدراسة', label: 'تقدّمي في الوحدات', href: '/dashboard/program/p1' }] }
  const renew = answerCampusQuestion({ desk: 'exams-appeals',
    question: 'كيف أجدد مدة الدراسة؟', programId: 'p1' }, expired)!
  expect(renew.intent).toContain('renew')
  expect(renew.answer).toContain('انتهت مدة دراستك')
  expect(renew.answer).toContain('التجديد')
  expect(renew.answer).not.toContain('لا تقييم أو التماس ظاهر')

  // 7) A pending applicant's status shows the full admin note with no
  //    blank segment or blank line.
  const pending: CampusContext = { ...waiting,
    programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: null, applicantOnly: true, state: 'pending' }],
    cards: waiting.cards.map(c => c.label === 'تتبّع الطلب'
      ? { ...c, detail: 'مطلوب استبدال مستندات /  / ملاحظة الإدارة: أعد رفع صورة الهوية بوضوح' } : c) }
  const status = answerCampusQuestion({ desk: 'admissions-officer',
    question: 'ما حالة طلبي؟', programId: 'p1' }, pending)!
  expect(status.answer).toContain('ملاحظة الإدارة: أعد رفع صورة الهوية بوضوح')
  expect(status.answer).not.toContain('/  /')
  expect(status.answer).not.toMatch(/\n\s*\n/)
})
