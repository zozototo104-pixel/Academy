import { serviceSource } from '../../src/components/campus/CampusService'
import { expect, test } from 'bun:test'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { suggest, visits } from '../../src/lib/campus-intents'
import type { CampusContext } from '../../src/lib/campus-context'

const context: CampusContext = {
  name: 'طالب تجريبي',
  programs: ['a', 'b'].map(id => ({ id, title: id, supervisor: null })),
  cards: [
    ...['a', 'b', undefined].map(programId => ({
      desk: 'finance-scholarships', label: 'مراجعة المنحة', programId,
      title: 'Grant ' + (programId ?? 'general'), detail: 'Review',
      href: programId ? '/apply?program=' + programId : '/apply',
    })),
    { desk: 'research', programId: 'researcher', title: 'Researcher', detail: 'Apply', label: 'فتح طلب الالتحاق', href: '/apply?program=researcher' },
    { desk: 'research', programId: 'a', title: 'Thesis A', detail: 'Draft', label: 'بحث التخرج', href: '/dashboard/program/a?tab=thesis' },
  ],
}

function ask(question: string, programId = 'a') {
  return answerCampusQuestion({ question, programId, desk: 'reception' }, context)!
}

test('a grant for a different programme is never an action or a fact for the selected one', () => {
  for (const id of ['a', 'b']) {
    const reply = ask('هل توجد منحة؟', id)
    expect(reply.answer).toContain('Grant general')
    expect(reply.answer).toContain('Grant ' + id)
    expect(reply.answer).not.toContain('Grant ' + (id === 'a' ? 'b' : 'a'))
    expect(reply.actions?.map(a => a.href)).toEqual(['/apply?program=' + id, '/apply'])
  }
})

test('researcher intake and a student thesis are separate actions', () => {
  expect(ask('بحث التخرج').actions?.map(a => a.href)).toEqual(['/dashboard/program/a?tab=thesis'])
  expect(ask('بحث التخرج', 'b').actions).toEqual([])
  expect(ask('اعتماد باحث').actions?.map(a => a.href)).toEqual(['/apply?program=researcher'])
})

test('spoken menu labels use the same destinations', () => {
  for (const visit of visits) expect(suggest(visit.label)[0]?.id).toBe(visit.id)
  expect(suggest('معادلة شهادتي')[0]?.id).toBe('register')
})

// Haris iPhone acceptance 2026-12-17: characters appeared, but the
// reception/finance suggested questions answered generically. Every chip
// on those desks must answer from live context, never the fallbacks.
test('reception and finance suggested questions never answer generically for a guest', async () => {
  const { directory } = await import('../../src/components/campus/campus-data')
  const guest: CampusContext = {
    name: null, programs: [], grantStatus: 'verified',
    cards: [
      { desk: 'admissions-officer', programId: 'p1', title: 'برنامج مفتوح', detail: 'التقديم مفتوح', label: 'فتح طلب الالتحاق', href: '/apply?program=p1' },
      { desk: 'finance-scholarships', programId: 'p1', title: 'منحة مفتوحة', detail: 'خصم ٢٥٪', label: 'مراجعة المنحة', href: '/apply?program=p1' },
    ],
  }
  for (const staff of directory.filter(s => ['reception', 'finance-scholarships'].includes(s.id))) {
    for (const topic of staff.topics) {
      const reply = answerCampusQuestion(
        { desk: staff.id as 'reception', question: topic.question }, guest)!
      expect(reply.answer, staff.id + '/' + topic.id).not.toContain('لم أتمكن من تحديد الخدمة')
      expect(reply.answer, staff.id + '/' + topic.id).not.toContain('لا تظهر لي بيانات مؤكدة')
    }
  }
})


// Haris law 2026-12-17: any free or suggested question at any desk must
// be answered in detail from live facts/official rules, routed to the
// specialist when needed, and never answered generically.
test('free questions at every desk get detailed, grounded answers', () => {
  const student: CampusContext = {
    name: 'طالب تجريبي', grantStatus: 'verified',
    programs: [{ id: 'p1', title: 'دبلوم تجريبي', supervisor: 'د. مشرفة تجريبية' }],
    cards: [
      { desk: 'admissions-officer', programId: 'p1', title: 'دبلوم تجريبي', detail: 'التقديم مفتوح — الوثائق: هوية وشهادة', label: 'فتح طلب الالتحاق', href: '/apply?program=p1' },
      { desk: 'finance-scholarships', programId: 'p1', title: 'منحة تجريبية', detail: 'خصم ٢٥٪ — مقاعد متبقية ٣', label: 'مراجعة المنحة', href: '/apply?program=p1' },
      { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة الدبلوم', detail: 'المتبقي ١٠٠ — الحالة جزئي', label: 'مراجعة الفاتورة', href: '/dashboard/invoices' },
      { desk: 'academic-supervisor', programId: 'p1', title: 'الفصل الأول', detail: 'النتيجة بانتظار الاعتماد', label: 'فتح البرنامج', href: '/dashboard/program/p1' },
      { desk: 'lecturer', programId: 'p1', title: 'محاضرة تجريبية', detail: 'غدًا ٧ مساءً', label: 'فتح المحاضرات', href: '/dashboard/program/p1?tab=lectures' },
      { desk: 'exams-appeals', programId: 'p1', title: 'امتحان وحدة', detail: 'محاولتان مستخدمتان', label: 'فتح التقييمات', href: '/dashboard/program/p1?tab=exams' },
      { desk: 'research', programId: 'researcher', title: 'اعتماد باحث', detail: 'التقديم مفتوح', label: 'فتح طلب الالتحاق', href: '/apply?program=researcher' },
    ],
  }
  const cases: Array<[string, string, RegExp]> = [
    ['reception', 'شو البرامج المفتوحة وهل بقدر أسجل من الموبايل؟', /دبلوم تجريبي|برنامج/],
    ['admissions-officer', 'شو الوثائق وخطوات التسجيل بالترتيب؟', /هوية|شهادة|وثائق/],
    ['finance-scholarships', 'إذا دفعت جزءًا بقدر أبدأ؟ اشرح التقسيط والاسترداد', /تقسيط|استرداد|فاتورة|جزئي/],
    ['finance-scholarships', 'شو المنح المتاحة وكم الخصم والمقاعد؟', /منحة تجريبية/],
    ['academic-supervisor', 'ليش الفصل الثاني مقفل وشو لازم أعمل بالترتيب؟', /الفصل الأول|اعتماد|نتيجة/],
    ['lecturer', 'متى محاضرتي وكيف أدخل إذا تأخرت؟', /محاضرة تجريبية|٧ مساء/],
    ['exams-appeals', 'رسبت بامتحان الوحدة، كم محاولة بقيت وكيف أعترض؟', /محاول|اعتراض|التماس/],
    ['research', 'شو خطوات اعتماد بحثي وشروط التقديم؟', /اعتماد باحث|باحث/],
    ['support', 'نسيت كلمة المرور ورابط الاستعادة ما وصل، شو أعمل؟', /استعادة|كلمة المرور|دعم/],
    ['administration', 'قدمت شكوى وما حدا رد، لمين أصعّد؟', /إدارة|تصعيد|تواصل/],
    // Wrong office: finance desk must route a supervisor question onward.
    ['finance-scholarships', 'كيف أتواصل مع مشرفي؟', /مشرفة تجريبية|مشرف/],
  ]
  const generic = ['لم أتمكن من تحديد الخدمة', 'لا تظهر لي بيانات مؤكدة', 'جرّب سؤالًا محددًا']
  for (const [desk, question, fact] of cases) {
    const reply = answerCampusQuestion(
      { desk: desk as 'reception', question, programId: 'p1' }, student)!
    for (const phrase of generic) expect(reply.answer, desk + ': ' + question).not.toContain(phrase)
    expect(reply.answer.length, desk + ': ' + question).toBeGreaterThan(70)
    expect(reply.answer, desk + ': ' + question).toMatch(fact)
    expect(
      (reply.actions?.length ?? 0) > 0 || /أول|ثم|افتح|راجع|خطوة/.test(reply.answer),
      desk + ': ' + question).toBe(true)
  }
})

test('access recovery and application open the original platform service inside the campus', () => {
  expect(serviceSource('/forgot-password')).toBe('/forgot-password')
  expect(serviceSource('/apply')).toBe('/apply')
  expect(serviceSource('/forgot-password?next=https://outside.invalid')).toBeNull()
})

test('official transcript link preserves a single selected programme without accepting extra parameters', () => {
  expect(serviceSource('/dashboard?tab=transcript')).toBe('/dashboard?tab=transcript')
  expect(serviceSource('/dashboard?tab=transcript&programId=qa-a')).toBe('/dashboard?tab=transcript&programId=qa-a')
  expect(serviceSource('/dashboard?tab=transcript&programId=qa-a&enrollmentId=e-a')).toBe('/dashboard?tab=transcript&programId=qa-a&enrollmentId=e-a')
  for (const href of [
    '/dashboard?tab=transcript&programId=',
    '/dashboard?tab=transcript&programId=qa-a&enrollmentId=e-a&enrollmentId=e-b',
    '/dashboard?tab=transcript&enrollmentId=e-a',
    '/dashboard?tab=transcript&programId=qa-a&enrollmentId=%2Fadmin',
    '/dashboard?tab=transcript&programId=qa-a&programId=qa-b',
    '/dashboard?tab=transcript&programId=%2Fadmin',
    '/dashboard?tab=transcript&next=https://example.invalid',
    'https://example.invalid/dashboard?tab=transcript',
  ]) expect(serviceSource(href)).toBeNull()
})

test('campus units and supervision keep an explicit strict programme inside the dashboard', () => {
  expect(serviceSource('/dashboard/program/qa-b?section=units')).toBe('/dashboard/program/qa-b?section=units&campusProgramScope=1')
  expect(serviceSource('/dashboard/program/qa-b?tab=supervision')).toBe('/dashboard/program/qa-b?tab=supervision&campusProgramScope=1')
  expect(serviceSource('/dashboard/program/qa-b?tab=thesis')).toBe('/campus/counter/thesis?programId=qa-b')
  expect(serviceSource('/dashboard/program/qa-b?tab=lectures')).toBe('/campus/lectures/qa-b')
  expect(serviceSource('/dashboard/program/qa-b?section=assignments')).toBe('/campus/work/qa-b/assignments')
})
