import { test, expect } from 'bun:test'

// Comprehensive reply criterion (Haris 2026-12-21): the AI phrasing is the
// only visible answer; deterministic layer supplies masked facts only.
test('composer sends masked facts only and returns one AI answer', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let sent=''
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      const { deadlineMs: _deadlineMs, ...request } = opts
      sent=JSON.stringify(request)
      const facts=opts.history[0].text
      const tokens=[...facts.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'ما في منح مفتوحة حاليًا. فاتورتك '+tokens.join(' و')+'، وأول خطوة تراجع مكتب المالية.'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'finance-scholarships',intent:'scholarship',actions:[],
      answer:'دبلوم إدارة الأزمات\\nلا توجد منح مفتوحة حاليًا.\\nفاتورة AACT-INV-2026-0065 بمبلغ 1200 دولار، المدفوع 0، المتبقي 1200 دولار.\\nلا توجد منح مفتوحة حاليًا.'}
    const out=await composeCampusReply(
      {desk:'finance-scholarships',question:'شو المنح المفتوحة وفواتيري والمتبقي وأول خطوة؟'},
      reply, undefined,
      {privateValues:['شادي قلجه','د. محمد المشرف','دبلوم إدارة الأزمات']})
    assert.equal(out.source,'ai')
    assert.doesNotMatch(out.answer,/شرح إضافي|من إدارة المكتب/)
    assert.match(out.answer,/AACT-INV-2026-0065/)
    assert.match(out.answer,/1200/)
    assert.doesNotMatch(sent,/شادي|قلجه|AACT-INV|1200|دبلوم إدارة الأزمات/)
    assert.match(sent,/\\{\\{F\\d+\\}\\}/)
  `])
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('composer emergency names AI failure when phrasing drops a fact placeholder twice', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>'جواب عام بلا حقائق.'}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'finance-scholarships',intent:'pay',actions:[],
      answer:'فاتورتك بمبلغ 1200 دولار والمتبقي 1200 دولار.\\nفاتورتك بمبلغ 1200 دولار والمتبقي 1200 دولار.'}
    const out=await composeCampusReply({desk:'finance-scholarships',question:'كم المتبقي؟'},reply)
    assert.equal(out.source,'records')
    assert.match(out.answer,/تعذّر/)
    assert.doesNotMatch(out.answer,/1200/)
  `])
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

import { answerCampusQuestion } from '../../src/lib/campus-talk'
import type { CampusContext } from '../../src/lib/campus-context'

const financeCtx = (remaining: number | null, state: 'active' | 'waiting' = 'active'): CampusContext => ({
  name: 'طالب', grantStatus: 'verified',
  programs: [{ id: 'p1', title: 'دبلوم الإدارة', supervisor: null, state, applicantOnly: state === 'waiting' }],
  cards: remaining === null ? [] : [
    { desk: 'finance-scholarships', programId: 'p1', title: 'فاتورة AACT-INV-9',
      detail: 'المتبقي ' + remaining + ' دولار · غير مدفوعة', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments' },
  ],
})

test('same question differs by account record and absence is explicit', () => {
  const q = { desk: 'finance-scholarships' as const, question: 'كم المتبقي عليّ من فواتيري؟', programId: 'p1' }
  const a = answerCampusQuestion(q, financeCtx(300))!
  const b = answerCampusQuestion(q, financeCtx(750))!
  const none = answerCampusQuestion(q, financeCtx(null))!
  expect(a.answer).toContain('300')
  expect(a.answer).not.toContain('750')
  expect(b.answer).toContain('750')
  expect(b.answer).not.toContain('300')
  expect(a.answer).not.toBe(b.answer)
  expect(none.answer).toMatch(/لم تظهر فاتورة|لا فواتير|غير ظاهرة/)
})

test('different questions and states do not collapse to one summary', () => {
  const waiting = financeCtx(null, 'waiting')
  const active = financeCtx(300, 'active')
  const pay = answerCampusQuestion({ desk: 'finance-scholarships', question: 'كم المتبقي عليّ؟', programId: 'p1' }, active)!
  const lecture = answerCampusQuestion({ desk: 'lecturer', question: 'متى محاضرتي القادمة؟', programId: 'p1' }, active)!
  const waitStatus = answerCampusQuestion({ desk: 'admissions-officer', question: 'ما حالة طلبي؟', programId: 'p1' }, waiting)!
  expect(pay.answer).not.toBe(lecture.answer)
  expect(waitStatus.answer).not.toBe(pay.answer)
  expect(lecture.answer).not.toContain('300')
})
