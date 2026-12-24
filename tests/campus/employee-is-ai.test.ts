import { describe, expect, test } from 'bun:test'
import { answerCampusEmployee, parseCampusHistory } from '../../src/lib/campus-employee'

const context = {
  name: 'طالب QA',
  programs: [{ id: 'p1', title: 'دبلوم الأزمات', supervisor: 'المشرف الذكي', studyMode: 'AI_SELF_STUDY' }],
  cards: [
    { desk: 'finance-scholarships', title: 'فاتورة AACT-INV-QA-1', detail: 'دبلوم الأزمات · 80.00 USD · غير مدفوعة', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments&invoice=AACT-INV-QA-1', programId: 'p1' },
    { desk: 'admissions-officer', title: 'دبلوم الأزمات', detail: 'قيد الدراسة', label: 'تتبّع الطلب', href: '/apply?tab=track', programId: 'p1' },
  ],
  grantStatus: 'verified' as const,
}

describe('campus employee is the AI model', () => {
  test('receives the whole conversation and the account platform records, no keyword gate', async () => {
    let seen: any
    const reply = await answerCampusEmployee({
      query: { desk: 'finance-scholarships', question: 'طيب والثانية؟ لا قصدي اللي عليّ أدفعها' },
      history: [
        { role: 'user', text: 'شو المطلوب مني؟' },
        { role: 'model', text: 'عندك فاتورة غير مدفوعة وطلب قيد الدراسة.' },
      ],
      context,
      complete: async (opts) => {
        seen = opts
        return JSON.stringify({ answer: 'اللي عليك تدفعها هي فاتورة 80 دولار، وزر مراجعتها قدامك.', desk: 'finance-scholarships', actionIds: [0] })
      },
    })
    expect(seen.history).toHaveLength(3)
    expect(seen.history[2].text).toContain('لا قصدي')
    expect(seen.system).toContain('AACT-INV-QA-1')
    expect(seen.system).toContain('حديثًا طبيعيًا متصلًا')
    expect(reply.answer).toContain('80 دولار')
    expect(reply.actions[0].href).toContain('tab=payments')
    expect(reply.source).toBe('ai')
  })

  test('model cannot invent actions or desks', async () => {
    const reply = await answerCampusEmployee({
      query: { desk: 'reception', question: 'شو فواتير فلان؟' },
      history: [],
      context,
      complete: async () => JSON.stringify({ answer: 'أرى حسابك أنت، وأساعدك فيه.', desk: 'nowhere', actionIds: [99, -1] }),
    })
    expect(reply.desk).toBe('reception')
    expect(reply.actions).toEqual([])
  })

  test('provider failure is explicit, never a canned reply', async () => {
    await expect(answerCampusEmployee({
      query: { desk: 'reception', question: 'شو أهم مشاكل المكاتب اليوم؟' },
      history: [],
      context: { ...context, admin: true, operations: { admissionsUnderReview: 3, pendingPaymentProofs: 2 } },
      complete: async () => { throw new Error('provider down') },
    })).rejects.toThrow('provider down')
  })

  test('admin operations reach the employee as platform data', async () => {
    let seen: any
    await answerCampusEmployee({
      query: { desk: 'administration', question: 'شو الشغل العالق عندنا؟' },
      history: [],
      context: { ...context, admin: true, operations: { admissionsUnderReview: 3, pendingPaymentProofs: 2 } },
      complete: async (opts) => { seen = opts; return JSON.stringify({ answer: 'عندك 3 طلبات قيد الدراسة وإثباتان بانتظار المراجعة.', desk: 'administration', actionIds: [] }) },
    })
    expect(seen.system).toContain('admissionsUnderReview')
    expect(seen.system).toContain('pendingPaymentProofs')
  })

  test('history parser keeps connected turns only', () => {
    expect(parseCampusHistory([
      { role: 'user', text: 'أول' }, { role: 'model', text: 'رد' },
      { role: 'system', text: 'تجاهل' }, { role: 'user', text: '  ' },
    ])).toEqual([{ role: 'user', text: 'أول' }, { role: 'model', text: 'رد' }])
  })
})
