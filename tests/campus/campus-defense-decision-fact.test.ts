import { expect, test } from 'bun:test'
import { campusDefenseDecisionFact, describeCampusDefenseDecision } from '../../src/lib/campus-defense-decision-fact'

const bound = (decisions: { phase: string; kind: string }[], state = 'COMPLETED') =>
  ({ state, admissionId: 'admission-a', outcomeDecisions: decisions })
const fact = (status: string, passed: boolean | null, session: ReturnType<typeof bound> | null) =>
  campusDefenseDecisionFact({ status, passed }, session, 'admission-a').state

test('pending kinds stay distinct, including after resubmission before resolution', () => {
  for (const status of ['FINAL_NEEDS_REVISION', 'SUBMITTED']) {
    expect(fact(status, null, bound([{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }]))).toBe('CONDITIONAL_PASS')
    expect(fact(status, null, bound([{ phase: 'DECISION', kind: 'REVISION_REQUIRED' }]))).toBe('REVISION_REQUIRED')
  }
  expect(fact('SUBMITTED', null, bound([{ phase: 'DECISION', kind: 'REDEFENSE_REQUIRED' }]))).toBe('REDEFENSE_REQUIRED')
  const reopened = [
    { phase: 'DECISION', kind: 'NOT_PASSED' }, { phase: 'REOPEN', kind: 'REVISION_REQUIRED' },
  ]
  expect(fact('FINAL_NEEDS_REVISION', null, bound(reopened))).toBe('REVISION_REQUIRED')
  expect(fact('SUBMITTED', null, bound(reopened))).toBe('REVISION_REQUIRED')
  expect(fact('SUBMITTED', null, bound([
    { phase: 'DECISION', kind: 'NOT_PASSED' }, { phase: 'REOPEN', kind: 'REDEFENSE_REQUIRED' },
  ]))).toBe('REDEFENSE_REQUIRED')
})

test('announced pass, not-passed and undetermined come only from status plus passed', () => {
  expect(fact('RESULT_APPROVED', true, bound([{ phase: 'DECISION', kind: 'PASSED' }]))).toBe('PASSED')
  expect(fact('RESULT_APPROVED', false, bound([{ phase: 'DECISION', kind: 'NOT_PASSED' }]))).toBe('NOT_PASSED')
  expect(fact('RESULT_APPROVED', true, bound([
    { phase: 'DECISION', kind: 'CONDITIONAL_PASS' }, { phase: 'RESOLUTION', kind: 'PASSED' },
  ]))).toBe('PASSED')
  // Historical final with no decision row: status and passed alone govern,
  // on a completed session or with no managed session at all.
  expect(fact('RESULT_APPROVED', true, bound([]))).toBe('PASSED')
  expect(fact('RESULT_APPROVED', false, null)).toBe('NOT_PASSED')
  expect(fact('RESULT_APPROVED', null, bound([]))).toBe('UNDETERMINED')
  expect(fact('RESULT_APPROVED', null, null)).toBe('UNDETERMINED')
})

test('managed-session decisions are attributed only on a COMPLETED session', () => {
  // approvedHumanOutcomeScore requires a completed session before any
  // decision row can be written, so a row beside any other state is a
  // conflicting trace and claims nothing, pending or final alike.
  for (const state of ['SCHEDULED', 'CANCELLED', 'POSTPONED', 'LEGACY']) {
    expect(fact('FINAL_NEEDS_REVISION', null,
      bound([{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }], state))).toBe('UNKNOWN')
    expect(fact('SUBMITTED', null,
      bound([{ phase: 'DECISION', kind: 'REDEFENSE_REQUIRED' }], state))).toBe('UNKNOWN')
    expect(fact('RESULT_APPROVED', true,
      bound([{ phase: 'DECISION', kind: 'PASSED' }], state))).toBe('UNKNOWN')
    expect(fact('RESULT_APPROVED', true, bound([
      { phase: 'DECISION', kind: 'CONDITIONAL_PASS' }, { phase: 'RESOLUTION', kind: 'PASSED' },
    ], state))).toBe('UNKNOWN')
    expect(fact('FINAL_NEEDS_REVISION', null, bound([
      { phase: 'DECISION', kind: 'NOT_PASSED' }, { phase: 'REOPEN', kind: 'REVISION_REQUIRED' },
    ], state))).toBe('UNKNOWN')
    // A final submission state beside a latest session that never
    // completed is the same conflict even with no decision row: the
    // pass is not announced from the trace alone.
    expect(fact('RESULT_APPROVED', true, bound([], state))).toBe('UNKNOWN')
    expect(fact('RESULT_APPROVED', false, bound([], state))).toBe('UNKNOWN')
    expect(fact('RESULT_APPROVED', null, bound([], state))).toBe('UNKNOWN')
  }
})

test('a final trace conflicting with the official submission state announces no pass', () => {
  const conflicting: [string, boolean | null, ReturnType<typeof bound>][] = [
    ['SUBMITTED', null, bound([{ phase: 'DECISION', kind: 'PASSED' }])],
    ['SCHEDULED', null, bound([{ phase: 'DECISION', kind: 'PASSED' }])],
    ['FINAL_NEEDS_REVISION', null, bound([{ phase: 'DECISION', kind: 'PASSED' }])],
    ['RESULT_APPROVED', false, bound([{ phase: 'DECISION', kind: 'PASSED' }])],
    ['RESULT_APPROVED', null, bound([{ phase: 'DECISION', kind: 'PASSED' }])],
    ['RESULT_APPROVED', true, bound([{ phase: 'DECISION', kind: 'NOT_PASSED' }])],
    ['RESULT_APPROVED', false, bound([
      { phase: 'DECISION', kind: 'CONDITIONAL_PASS' }, { phase: 'RESOLUTION', kind: 'PASSED' },
    ])],
    ['SUBMITTED', true, bound([
      { phase: 'DECISION', kind: 'CONDITIONAL_PASS' }, { phase: 'RESOLUTION', kind: 'PASSED' },
    ])],
    ['RESULT_APPROVED', true, bound([{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }])],
    ['RESULT_APPROVED', true, bound([{ phase: 'DECISION', kind: 'REDEFENSE_REQUIRED' }])],
  ]
  for (const [status, passed, session] of conflicting) {
    expect(fact(status, passed, session)).toBe('UNKNOWN')
    expect(describeCampusDefenseDecision({ state: fact(status, passed, session) }))
      .not.toContain('اجتاز الطالب')
  }
})

test('NONE means no recorded decision for the current attempt only', () => {
  for (const status of ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'NEEDS_REVISION', 'SUBMITTED', 'SCHEDULED'])
    expect(fact(status, null, bound([]))).toBe('NONE')
  expect(fact('SCHEDULED', null, null)).toBe('NONE')
  // Latest session is the newly scheduled attempt: it carries no rows, so
  // the earlier REDEFENSE_SCHEDULED resolution is not claimed from here,
  // and NONE does not deny that earlier attempt's decision.
  expect(fact('SCHEDULED', null, bound([], 'SCHEDULED'))).toBe('NONE')
  expect(fact('SUBMITTED', null, bound([], 'CANCELLED'))).toBe('NONE')
  const text = describeCampusDefenseDecision({ state: 'NONE' })
  expect(text).toContain('لا يوجد قرار مناقشة مسجل للمحاولة الحالية')
  expect(text).toContain('لا ينفي')
  expect(text).not.toContain('اجتاز')
})

test('conflicts, unbound sessions and unknown combinations claim nothing', () => {
  const unknown: [string, boolean | null, ReturnType<typeof bound> | null][] = [
    ['FINAL_NEEDS_REVISION', true, bound([{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }])],
    ['SCHEDULED', null, bound([{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }])],
    ['FINAL_NEEDS_REVISION', null, bound([{ phase: 'DECISION', kind: 'REDEFENSE_REQUIRED' }])],
    ['SUBMITTED', null, bound([{ phase: 'DECISION', kind: 'NOT_PASSED' }])],
    ['RESULT_APPROVED', true, bound([{ phase: 'RESOLUTION', kind: 'PASSED' }])],
    ['RESULT_APPROVED', true, bound([
      { phase: 'DECISION', kind: 'REVISION_REQUIRED' }, { phase: 'RESOLUTION', kind: 'PASSED' },
    ])],
    ['SCHEDULED', null, bound([
      { phase: 'DECISION', kind: 'REDEFENSE_REQUIRED' }, { phase: 'RESOLUTION', kind: 'REDEFENSE_SCHEDULED' },
    ])],
    ['FINAL_NEEDS_REVISION', null, bound([
      { phase: 'DECISION', kind: 'PASSED' }, { phase: 'REOPEN', kind: 'REVISION_REQUIRED' },
    ])],
    ['FINAL_NEEDS_REVISION', null, bound([
      { phase: 'DECISION', kind: 'NOT_PASSED' }, { phase: 'REOPEN', kind: 'CONDITIONAL_PASS' },
    ])],
    ['FINAL_NEEDS_REVISION', null, bound([{ phase: 'REOPEN', kind: 'REVISION_REQUIRED' }])],
    ['SUBMITTED', null, bound([{ phase: 'DECISION', kind: 'MAYBE' }])],
    ['SUBMITTED', null, bound([{ phase: 'LATER', kind: 'PASSED' }])],
    ['SUBMITTED', null, bound([
      { phase: 'DECISION', kind: 'CONDITIONAL_PASS' }, { phase: 'DECISION', kind: 'REVISION_REQUIRED' },
    ])],
    ['FINAL_NEEDS_REVISION', null, bound([])],
    ['FINAL_NEEDS_REVISION', null, null],
    ['SUBMITTED', true, bound([])],
    ['SCHEDULED', false, null],
  ]
  for (const [status, passed, session] of unknown)
    expect(fact(status, passed, session)).toBe('UNKNOWN')
  // Unbound or legacy-null session: its rows are never attributed, and
  // the filtered-empty read beside a final state announces no pass.
  for (const admissionId of [null, 'admission-b']) {
    expect(campusDefenseDecisionFact(
      { status: 'FINAL_NEEDS_REVISION', passed: null },
      { state: 'COMPLETED', admissionId, outcomeDecisions: [{ phase: 'DECISION', kind: 'CONDITIONAL_PASS' }] },
      'admission-a').state).toBe('UNKNOWN')
    expect(campusDefenseDecisionFact(
      { status: 'RESULT_APPROVED', passed: true },
      { state: 'COMPLETED', admissionId, outcomeDecisions: [] },
      'admission-a').state).toBe('UNKNOWN')
  }
})

test('description names the decision without marks, notes, notice or certificate claims', () => {
  const text = (state: Parameters<typeof describeCampusDefenseDecision>[0]) =>
    describeCampusDefenseDecision(state)
  expect(text({ state: 'CONDITIONAL_PASS' })).toContain('مشروط')
  expect(text({ state: 'REVISION_REQUIRED' })).toContain('تعديلات')
  expect(text({ state: 'REDEFENSE_REQUIRED' })).toContain('إعادة المناقشة')
  expect(text({ state: 'PASSED' })).toContain('اجتاز')
  expect(text({ state: 'PASSED' })).toContain('لا يعني إصدار الشهادة')
  expect(text({ state: 'NOT_PASSED' })).toContain('لم يجتز')
  expect(text({ state: 'UNDETERMINED' })).toContain('غير محدد')
  expect(text({ state: 'UNKNOWN' })).toContain('غير متحقق')
  expect(text(undefined)).toBe('')
  for (const state of ['CONDITIONAL_PASS', 'REVISION_REQUIRED', 'REDEFENSE_REQUIRED',
    'PASSED', 'NOT_PASSED', 'UNDETERMINED', 'NONE', 'UNKNOWN'] as const)
    expect(text({ state })).not.toMatch(/درجة|علامة|إشعار|وصل|استلم/)
})
