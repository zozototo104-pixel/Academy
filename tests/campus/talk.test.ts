import { describe, expect, test } from 'bun:test'
import { answerCampusQuestion, parseCampusQuestion } from '../../src/lib/campus-talk'
import type { CampusContext } from '../../src/lib/campus-context'

const offer = {
  programId: 'offer', desk: 'admissions-officer', title: 'الإدارة العامة', detail: 'دبلوم',
  href: '/apply?program=offer', label: 'فتح طلب الالتحاق',
}
const guest: CampusContext = { name: null, programs: [], cards: [offer] }
const student: CampusContext = {
  name: 'طالب',
  programs: [
    { id: 'p1', title: 'البرنامج الأول', supervisor: 'المشرف الأول' },
    { id: 'p2', title: 'البرنامج الثاني', supervisor: 'المشرف الثاني' },
  ],
  cards: [
    offer,
    ...['p1', 'p2'].map(programId => ({
      programId, desk: 'finance-scholarships', title: 'فاتورة ' + programId,
      detail: 'قيد المراجعة', href: '/dashboard?tab=payments', label: 'مراجعة الفاتورة',
    })),
    { programId: 'p1', desk: 'lecturer', title: 'لقاء خاص', detail: 'غدًا', href: '/dashboard?tab=lectures', label: 'فتح المحاضرات' },
    { programId: 'p1', desk: 'admissions-officer', title: 'طلب قائم', detail: 'بانتظار وثيقة', href: '/apply?tab=track', label: 'تتبّع الطلب' },
  ],
}

function ask(question: string, programId?: string, context = student) {
  return answerCampusQuestion({ desk: 'reception', question, programId }, context)
}

describe('campus service dialogue', () => {
  test('rejects malformed input and ignores forged identity, context and actions', () => {
    for (const value of [null, [], {}, { desk: 'admin', question: 'طلب' }, { desk: 'advisor', question: ' ' },
      { desk: 'advisor', question: 'x'.repeat(501) }, { desk: 'advisor', question: 'طلب', programId: 1 }]) {
      expect(parseCampusQuestion(value)).toBeNull()
    }
    const query = parseCampusQuestion({ desk: 'advisor', question: ' من مشرفي؟ ', userId: 'p1', cards: student.cards, action: 'send' })
    expect(query).toEqual({ desk: 'advisor', question: 'من مشرفي؟', programId: undefined })
    expect(answerCampusQuestion(query!, guest)?.answer).not.toContain('المشرف الأول')
  })

  test('public catalogue is never evidence of enrolment or supervisor assignment', () => {
    expect(ask('كيف أسجل في برنامج الإدارة العامة؟', 'p1')?.answer).toContain('الإدارة العامة')
    expect(ask('كيف أسجّل؟', 'offer', guest)?.answer).toContain('الإدارة العامة')
    expect(ask('من مشرفي؟', 'offer', guest)?.answer).toContain('لا تظهر')
    expect(ask('هل دفعت؟', 'p1', guest)).toBeNull()
    expect(ask('من مشرفي؟', 'foreign')).toBeNull()
    expect(ask('من مشرفي؟', 'offer', { ...student, programs: student.programs.slice(0, 1) })?.answer).not.toContain('المشرف الأول')
  })

  test('requires disambiguation and excludes other programs and other desks', () => {
    expect(ask('ما حالة فاتورتي؟')?.answer).toContain('اختر البرنامج')
    const bill = ask('هل دَفَعْتُ؟', 'p1')
    expect(bill?.desk).toBe('finance-scholarships')
    expect(bill?.answer).toContain('فاتورة p1')
    expect(bill?.answer).not.toContain('p2')
    expect(bill?.answer).not.toContain('لقاء خاص')
    expect(ask('من مشرفي؟', 'p2')?.answer).toContain('المشرف الثاني')
    expect(ask('موعد محاضرة الدفعة؟', 'p1')?.answer).toContain('لقاء خاص')
    expect(ask('ما حالة طلبي؟', 'p1')?.answer).toContain('بانتظار وثيقة')
    expect(ask('كيف أسجل؟', 'p1')?.answer).not.toContain('بانتظار وثيقة')
  })

  test('does not approve refunds or report unrelated invoices as grants', () => {
    expect(ask('استرداد فاتورة', 'p1')?.answer).not.toContain('فاتورة p1')
    expect(ask('منحة', 'p1')?.answer).not.toContain('فاتورة p1')
    expect(ask('تقديم التماس', 'p1')?.desk).toBe('exams-appeals')
    expect(ask('أريد شهادة التخرج', 'p1')?.desk).toBe('research')
    expect(ask('أبحث عن مشرفي', 'p2')?.desk).toBe('advisor')
    expect(ask('حالة رسالة الماجستير')?.desk).toBe('research')
    expect(parseCampusQuestion({ desk: 'faculty-exams', question: 'تقييم' })?.desk).toBe('exams-appeals')
    expect(ask('تسجيل الدخول')?.desk).toBe('support')
    expect(ask('سؤال غامض')?.answer).toContain('لم أتمكن')
  })
})

test('scholarship availability is computed before the display cap and preserves named grants', () => {
  const full = Array.from({ length: 8 }, (_, i) => ({
    desk: 'finance-scholarships', title: 'حملة مغلقة ' + i, detail: 'المقاعد ممتلئة',
    href: '/apply?program=p1', label: 'منحة ممتلئة', programId: 'p1',
  }))
  const open = { ...full[0], title: 'منحة رسالة', detail: 'مقعد متبقٍ', label: 'مراجعة المنحة' }
  const ctx: CampusContext = { ...guest, grantStatus: 'verified', cards: [...full, open] }
  const ask = (question: string, context: CampusContext = ctx) =>
    answerCampusQuestion({ desk: 'finance-scholarships', question }, context)
  const broad = ask('شو في منح متاحة؟')
  expect(broad?.answer).toContain('منحة رسالة')
  expect(broad?.answer).not.toContain('لا تظهر منح متاحة')
  const named = ask('شو وضع المنحة حملة مغلقة 3')
  expect(named?.answer).toContain('حملة مغلقة 3')
  expect(named?.answer).toContain('المقاعد ممتلئة')
  expect(named?.answer).not.toContain('منحة رسالة')
  expect(ask('شو في منح متاحة؟', { ...ctx, cards: [] })?.answer).toContain('لا تظهر منح عامة متاحة حاليًا في الأكاديمية')
  const failed = ask('شو في منح متاحة؟', { ...ctx, cards: [], grantStatus: 'unverified' })
  expect(failed?.answer).toContain('تعذّر التحقق')
  expect(failed?.answer).not.toContain('لا تظهر منح عامة متاحة')
  const selected = answerCampusQuestion({ desk: 'finance-scholarships', question: 'شو في منح متاحة؟', programId: 'p2' }, { ...student, grantStatus: 'verified', cards: [] })
  expect(selected?.answer).toContain('لا تظهر منح متاحة حاليًا لبرنامج «البرنامج الثاني»')
})
