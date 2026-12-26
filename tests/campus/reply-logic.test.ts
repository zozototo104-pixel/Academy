import { expect, test } from 'bun:test'
import type { CampusContext } from '../../src/lib/campus-context'
import { answerCampusQuestion } from '../../src/lib/campus-talk'

// Haris 2026-12-21: fix the reply LOGIC, not question by question.
// Wide sample: every role/state x ready/free/compound/negation/follow-up.
// Invariants for every answer: no staff summary stack, no duplicated lines,
// no bare program title first line, bounded length/lines (tour exempt),
// and no fact from another role's scope.
const admin: CampusContext = { role: 'ADMIN', name: 'QA', admin: true, programs: [], cards: [], paidTransactions: 91,
  staffSummary: 'طلبات الالتحاق المعلقة 3 · طلبات المقر المفتوحة 2 · الفواتير غير المسددة 14 · الحاضرون 6 · التدريب 1 · التماسات إعادة الفتح 4 · العمليات المدفوعة 91',
  staffFacts: { admissions: 'طلبات الالتحاق المعلقة 3', requests: 'طلبات المقر المفتوحة 2',
    issues: 'في المقر 2 من البلاغات وطلبات المراجعة المفتوحة.', presence: 'الحاضرون 6 · التدريب 1',
    unpaid: 'الفواتير غير المسددة 14', appeals: 'التماسات إعادة الفتح المعلقة 4',
    finance: 'المبالغ المدفوعة 500 USD', exams: 'مراجعة الدرجات المعلقة 1',
    schedule: 'محاضرة اليوم 18:00', research: 'تسليمات الرسائل 7', certificates: 'شهادات بانتظار الإصدار 2' } }
const supervisor: CampusContext = { role: 'SUPERVISOR', name: 'QA', programs: [], cards: [],
  staffSummary: 'طلابك 5 · التماسات إعادة الفتح 2',
  staffFacts: { appeals: 'التماسات إعادة الفتح لطلابك 2', academic: 'تسجيلات طلابك الجارية 5',
    exams: 'مراجعة درجات طلابك 1', schedule: 'محاضرتك 18:00' } }
const waiting: CampusContext = { role: 'STUDENT', name: 'QA',
  programs: [{ id: 'p1', title: 'برنامج أول', state: 'waiting', supervisor: null, applicantOnly: true, studyMode: 'HUMAN_LECTURER' }],
  cards: [{ programId: 'p1', desk: 'admissions-officer', title: 'برنامج أول', detail: 'بانتظار إطلاق الدفعة', label: 'تتبّع الطلب', href: '/apply' },
    { programId: 'p1', desk: 'finance-scholarships', title: 'برنامج أول', detail: 'فاتورة 1200 غير مسددة', label: 'مراجعة الفاتورة', href: '/pay' }] }
const active: CampusContext = { role: 'STUDENT', name: 'QA',
  programs: [{ id: 'p1', title: 'برنامج أول', state: 'active', supervisor: null, studyMode: 'AI_SELF_STUDY' }],
  cards: [{ programId: 'p1', desk: 'academic-supervisor', title: 'برنامج أول', detail: '60٪ · المتبقي التخطيط', label: 'تقدّمي في الوحدات', href: '/p' },
    { programId: 'p1', desk: 'exams-appeals', title: 'برنامج أول', detail: 'رصيد محاولاتك المتبقي 2', label: 'امتحانات البرنامج', href: '/e' }] }
const guest: CampusContext = { role: 'GUEST', name: null, programs: [], cards: [] }
const contexts = { admin, supervisor, waiting, active, guest }
const questions = [
  'شو وضع المقر اليوم', 'هل في مشاكل', 'كم محاولة بقيت شو اخبار الامتحاناتلي؟',
  'شو اخبارك', 'كيف الجو عندكم', 'بدي احكي مع حدا', 'شو الجديد', 'ساعدني',
  'ما بعرف شو اسأل', 'شو برنامجي', 'كيف اسجل', 'بدي شهادتي', 'شو وضع طلابي',
  'كم عملية دفع', 'في التماسات', 'شو المنح', 'وين فاتورتي', 'متى المحاضرة',
  'ما بدي فاتورة، بدي اعرف محاولاتي', 'شو المنح ووين فاتورتي ومتى بتفتح الامتحانات؟',
  'طيب وبعدين؟', 'وين اروح', 'شكرا الك', 'مين انت',
]
test('منطق الرد: عينة واسعة بلا تكديس ولا تسريب نطاق', () => {
  for (const [name, ctx] of Object.entries(contexts)) {
    for (const question of questions) {
      const reply = answerCampusQuestion(
        { desk: 'reception', question, programId: ctx.programs[0]?.id }, ctx)!
      const a = reply.answer
      expect(a.trim().length, name + ' | ' + question).toBeGreaterThan(0)
      if (ctx.staffSummary) expect(a, name + ' | ' + question).not.toContain(ctx.staffSummary)
      const lines = a.split('\n').map(l => l.trim()).filter(Boolean)
      expect(new Set(lines).size, name + ' | ' + question).toBe(lines.length)
      expect(lines[0], name + ' | ' + question).not.toBe('برنامج أول')
      if (reply.intent !== 'tour') {
        expect(a.length, name + ' | ' + question).toBeLessThanOrEqual(/كيف/.test(question) ? 1150 : 900)
        expect(lines.length, name + ' | ' + question).toBeLessThanOrEqual(6)
      }
      if (name !== 'admin')
        expect(a, name + ' | ' + question).not.toMatch(/العمليات المدفوعة 91|الفواتير غير المسددة 14|طلبات الالتحاق المعلقة 3/)
      if (name === 'guest' || name === 'waiting' || name === 'active')
        expect(a, name + ' | ' + question).not.toMatch(/الحاضرون 6|بلاغات المقر|طلبات المقر المفتوحة 2/)
    }
  }
})
test('السؤال الغامض يطلب تحديدًا بلا كومة سجل ولا قائمة مواضيع', () => {
  for (const ctx of [admin, supervisor, active, guest]) {
    const reply = answerCampusQuestion({ desk: 'reception', question: 'شو اخبارك' }, ctx)!
    expect(reply.answer).not.toContain('هل تقصد أحد هذه المواضيع')
    expect(reply.answer.split('\n').filter(Boolean).length).toBeLessThanOrEqual(3)
  }
})
